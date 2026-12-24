/**
 * P09.2a2 — CRM: SENDING A CAMPAIGN (Inflect Business), against the real
 * database with row-level security live, to the simulated mail sink.
 *
 * The rules this part carries: a person starts, pauses and resumes an
 * approved campaign; dispatch hands each frozen eligible recipient to the
 * sink once, under one delivery key per recipient and revision, asking CRM
 * again under the address's lock first, so a withdrawal recorded after the
 * freeze is never written to; every stop CRM records is pushed to the sink,
 * which keeps its own record and refuses a stopped address itself; when CRM
 * is found behind the sink, as after a restore from an older backup, the
 * stops it lost are written back, the messages it forgot it sent are
 * recorded and never sent again, and every campaign is held until a person
 * releases the hold; a cancellation settles what was handed over as sent
 * and nothing after it leaves; the brake stops every start, resume and
 * batch; the database refuses a rewritten delivery, sink entry, cursor or
 * acknowledgement; and another workspace, or one without CRM, reads and
 * changes nothing.
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import { createCrmIntakeForm, publishCrmIntakeForm } from '@/app-layer/usecases/crm/intake-forms';
import { submitCrmIntake } from '@/app-layer/usecases/crm/intake-public';
import { recordCrmConsentWithdrawal } from '@/app-layer/usecases/crm/consent';
import { createCrmPerson } from '@/app-layer/usecases/crm/people';
import { addConsentedCrmListSubscriptions, createCrmMarketingList } from '@/app-layer/usecases/crm/marketing-lists';
import { recordCrmSuppression } from '@/app-layer/usecases/crm/marketing-suppressions';
import { createCrmCampaign } from '@/app-layer/usecases/crm/marketing-campaigns';
import { reviseCrmCampaign, sendCrmCampaignTest } from '@/app-layer/usecases/crm/campaign-revisions';
import { campaignHashOf, submitCampaignMessageToSinkInTx } from '@/app-layer/usecases/crm/marketing-sink';
import { decideCrmCampaign, freezeCrmCampaignAudience, getCrmCampaignDetail } from '@/app-layer/usecases/crm/campaign-decisions';
import {
    campaignDeliveryKey,
    readCrmMarketingDispatchState,
    releaseCrmMarketingDispatchHold,
    runCrmCampaignDispatch,
    type CrmCampaignDispatchRun,
} from '@/app-layer/usecases/crm/campaign-dispatch';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { dispatchModuleOutbox } from '@/app-layer/jobs/module-outbox-dispatch';
import { executorRegistry } from '@/app-layer/jobs/executor-registry';
import { appendModuleEvent, type ModuleEventJobPayload } from '@/app-layer/automation/module-outbox';
import { MODULE_POLICY_REVISION } from '@/lib/modules/gate';
import { appendOptOutPushInTx, applyCrmMarketingOptOutPush } from '@/app-layer/usecases/crm/marketing-optout-push';

let mockDispatchActive = true;
jest.mock('@/lib/crm/campaign-brake', () => ({
    get CRM_CAMPAIGN_DISPATCH_ACTIVE() {
        return mockDispatchActive;
    },
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

/** Digits only, so no fixture name can spell a word another suite matches on. */
const SUITE = randomUUID().replace(/[^0-9]/g, '').slice(0, 8).padEnd(8, '0');
const ORG_A = `cqcd-a-${SUITE}`;
const ORG_B = `cqcd-b-${SUITE}`;
const ORG_C = `cqcd-c-${SUITE}`;
/** CRM alone (EXPLICIT policy, CRM granted). */
const T1 = `cqcd-t1-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T2 = `cqcd-t2-${SUITE}`;
/** Another organization's workspace holding CRM. */
const T3 = `cqcd-t3-${SUITE}`;
const TENANTS = [T1, T2, T3];

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'owner' | 'manager' | 'seller' | 'owner2' | 'owner3', string> = {
    owner: '',
    manager: '',
    seller: '',
    owner2: '',
    owner3: '',
};

async function ctxOf(tenantId: string, userId: string, crm: Record<string, boolean> = {}): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId }, userId);
    return makeRequestContext(t.role, {
        requestId: randomUUID(),
        userId,
        tenantId: t.tenant.id,
        tenantSlug: t.tenant.slug,
        role: t.role,
        membershipRole: t.membership.role,
        permissions: t.permissions,
        appPermissions: { ...t.appPermissions, crm: { ...t.appPermissions.crm, ...crm } },
        heldModules: t.heldModules,
    });
}

/** The ADMIN prepares, starts and releases: a marketer and a sales manager. */
const marketer = () => ctxOf(T1, user.manager);
/** The OWNER approves, here holding only the approval key, as a custom role would give it. */
const approver = () => ctxOf(T1, user.owner, { campaigns_manage: false });
const seller = () => ctxOf(T1, user.seller);

async function reasonOf(p: Promise<unknown>): Promise<{ status: number; reason: string | undefined }> {
    try {
        await p;
    } catch (err) {
        const e = err as { status?: number; details?: { reason?: string } };
        return { status: e.status ?? 0, reason: e.details?.reason };
    }
    throw new Error('expected a refusal');
}

let seq = 0;
const cmd = (label: string) => `${label}-${SUITE}-${++seq}`;
const purpose = () => `promo_${SUITE}_${++seq}`;
const address = (n: number) => `buyer${n}-${SUITE}@dispatch.example.test`;

const MESSAGE = {
    subjectBg: 'Новини за {{first_name|приятели}}',
    subjectEn: 'News for {{first_name|friends}}',
    bodyBg: 'Здравейте, {{full_name|приятели}}.\n\nОтписване: {{unsubscribe_link}}',
    bodyEn: 'Hello, {{full_name|friends}}.\n\nUnsubscribe: {{unsubscribe_link}}',
};

async function consentForm(purposeKey: string): Promise<{ publicId: string; purposeKey: string }> {
    const owner = await ctxOf(T1, user.owner);
    const form = await createCrmIntakeForm(owner, { title: `Абонамент ${SUITE} ${++seq}` });
    const published = await publishCrmIntakeForm(owner, form.id, {
        expectedVersion: form.version,
        definition: {
            fields: [
                { field: 'personName', required: true },
                { field: 'email', required: true },
            ],
            consents: [{ key: purposeKey, channel: 'EMAIL', label: 'Send me offers by e-mail.' }],
            sourceCode: 'website-offers',
            assigneeUserIds: [user.seller],
        } as never,
    });
    return { publicId: published.form.publicId, purposeKey };
}

async function grant(form: { publicId: string; purposeKey: string }, at: string): Promise<void> {
    expect(
        await submitCrmIntake(form.publicId, {
            submissionKey: `sub-${randomUUID()}`,
            formVersion: 1,
            fields: { personName: 'Купувач Тестов', email: at },
            consents: { [form.purposeKey]: true },
        }),
    ).toEqual({ status: 'RECEIVED' });
}

type Queued = { jobName: string; payload: ModuleEventJobPayload };

/** Publish one workspace's outbox, as the every-minute dispatcher does. */
async function publish(tenantId: string): Promise<Queued[]> {
    const queued: Queued[] = [];
    await dispatchModuleOutbox(
        { tenantId },
        {
            isConsumer: async (jobName: string) => executorRegistry.has(jobName),
            publish: async (jobName: string, payload: ModuleEventJobPayload) => {
                queued.push({ jobName, payload });
            },
        },
    );
    return queued;
}

/**
 * Publish the outbox and run what it holds, as the worker would: every
 * opt-out push through the registry first, then each campaign's dispatch
 * event as one batch of `batchSize`.
 */
async function pump(tenantId: string, batchSize = 3): Promise<CrmCampaignDispatchRun[]> {
    const queued = await publish(tenantId);
    for (const q of queued.filter((x) => x.jobName === 'crm-marketing-optout-push')) {
        expect(await executorRegistry.execute('crm-marketing-optout-push', q.payload)).toMatchObject({ success: true });
    }
    const runs: CrmCampaignDispatchRun[] = [];
    for (const q of queued.filter((x) => x.jobName === 'crm-campaign-dispatch')) runs.push(await runCrmCampaignDispatch(q.payload, { batchSize }));
    return runs;
}

/** Pump until no campaign asks for another batch. */
async function drain(tenantId: string, batchSize = 3): Promise<CrmCampaignDispatchRun[]> {
    const all: CrmCampaignDispatchRun[] = [];
    for (let i = 0; i < 20; i += 1) {
        const runs = await pump(tenantId, batchSize);
        all.push(...runs);
        if (runs.length === 0) return all;
    }
    throw new Error('dispatch never settled');
}

/** An approved campaign over `count` consented people numbered from `first`, `stopped` of them suppressed before the freeze. */
async function approvedCampaign(first: number, count: number, stopped: number[] = []) {
    const purposeKey = purpose();
    const form = await consentForm(purposeKey);
    const people: Array<{ id: string; n: number }> = [];
    for (let n = first; n < first + count; n += 1) {
        const p = await createCrmPerson(await seller(), { fullName: `Купувач ${n}`, email: address(n), visibility: 'TEAM' });
        people.push({ id: p.id, n });
        await grant(form, address(n));
    }
    const list = await createCrmMarketingList(await marketer(), { label: `Оферти ${SUITE} ${++seq}`, purposeKey, defaultLanguage: 'bg' });
    expect((await addConsentedCrmListSubscriptions(await marketer(), list.id)).added).toBe(count);
    for (const n of stopped) await recordCrmSuppression(await marketer(), { address: address(n), code: 'REQUESTED' });
    const c = await createCrmCampaign(await marketer(), { label: `Кампания ${SUITE} ${++seq}`, listId: list.id });
    const r = await reviseCrmCampaign(await marketer(), c.id, { ...MESSAGE, expectedVersion: c.version, commandId: cmd('rev') });
    const f = await freezeCrmCampaignAudience(await marketer(), c.id, { expectedVersion: r.campaign.version, commandId: cmd('frz') });
    await sendCrmCampaignTest(await marketer(), c.id, { language: 'bg', commandId: cmd('tst') });
    await sendCrmCampaignTest(await marketer(), c.id, { language: 'en', commandId: cmd('tst') });
    const s = await decideCrmCampaign(await marketer(), c.id, { kind: 'SUBMIT', expectedVersion: f.campaign.version, commandId: cmd('sub') });
    const a = await decideCrmCampaign(await approver(), c.id, { kind: 'APPROVE', expectedVersion: s.campaign.version, commandId: cmd('apr') });
    // The sink hears of every grant and stop before anything is sent.
    await pump(T1);
    return { purposeKey, people, campaign: a.campaign, revisionId: r.revision.id };
}

const start = async (campaignId: string, expectedVersion: number) =>
    (await decideCrmCampaign(await marketer(), campaignId, { kind: 'START', expectedVersion, commandId: cmd('go') })).campaign;

const versionOf = async (campaignId: string) => (await prisma.crmCampaign.findUniqueOrThrow({ where: { id: campaignId } })).version;

/** The campaign's messages the sink accepted for recipients (tests apart). */
const sunk = (campaignId: string) =>
    prisma.crmMarketingSinkMessage.findMany({ where: { tenantId: T1, campaignId, testUserId: null }, orderBy: { acceptedAt: 'asc' } });

const deliveriesOf = (campaignId: string) =>
    prisma.crmCampaignDelivery.findMany({ where: { tenantId: T1, campaignId }, orderBy: { claimedAt: 'asc' } });

/** Run raw SQL as the application role, inside one tenant, so the triggers and RLS both apply. */
async function asAppUser<T>(tenantId: string, fn: (tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0]) => Promise<T>): Promise<T> {
    return prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL ROLE app_user`);
        await tx.$executeRawUnsafe(`SELECT set_config('app.tenant_id', $1, true)`, tenantId);
        await tx.$executeRawUnsafe(`SELECT set_config('app.held_modules', 'CRM', true)`);
        return fn(tx);
    });
}

async function dbRefusal(fn: () => Promise<unknown>): Promise<string> {
    try {
        await fn();
    } catch (err) {
        return String((err as Error).message);
    }
    throw new Error('expected the database to refuse');
}

// ─── A restore from an older backup, for CRM's tables only ───────────────

/** Tables whose rows written after the backup a restore takes away. The sink is the provider's: never restored. */
const RESTORED_TABLES = ['CrmCampaignDelivery', 'CrmConsentEvent', 'CrmSuppression', 'CrmCampaignDecision', 'ModuleOutboxEvent', 'CrmTimelineEvent'] as const;

async function backup(tenantId: string) {
    const ids: Record<string, string[]> = {};
    for (const table of RESTORED_TABLES) {
        ids[table] = (await prisma.$queryRawUnsafe<Array<{ id: string }>>(`SELECT "id" FROM "${table}" WHERE "tenantId" = $1`, tenantId)).map((r) => r.id);
    }
    const state = await prisma.crmMarketingDispatchState.findFirstOrThrow({ where: { tenantId } });
    const outbox = await prisma.moduleOutboxEvent.findMany({
        where: { tenantId },
        select: { id: true, publishedAt: true, consumedAt: true, heldBackAt: true },
    });
    const campaigns = await prisma.crmCampaign.findMany({ where: { tenantId }, select: { id: true, status: true, version: true } });
    return { ids, state, outbox, campaigns };
}

/** Put CRM's rows back as they stood at the backup, as restoring the database would; the triggers do not run. */
async function restore(tenantId: string, b: Awaited<ReturnType<typeof backup>>): Promise<void> {
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        for (const table of RESTORED_TABLES) {
            await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = $1 AND NOT ("id" = ANY($2::text[]))`, tenantId, b.ids[table]);
        }
        for (const o of b.outbox) {
            await tx.moduleOutboxEvent.updateMany({ where: { id: o.id }, data: { publishedAt: o.publishedAt, consumedAt: o.consumedAt, heldBackAt: o.heldBackAt } });
        }
        for (const c of b.campaigns) await tx.crmCampaign.updateMany({ where: { id: c.id }, data: { status: c.status, version: c.version } });
        await tx.crmMarketingDispatchState.updateMany({
            where: { tenantId },
            data: {
                feedCursor: b.state.feedCursor,
                lastSyncedAt: b.state.lastSyncedAt,
                holdCode: b.state.holdCode,
                heldAt: b.state.heldAt,
                releasedAt: b.state.releasedAt,
                releasedByUserId: b.state.releasedByUserId,
                version: b.state.version,
            },
        });
    });
}

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    orgId[ORG_A] = (await prisma.organization.create({ data: { name: ORG_A, slug: ORG_A, modulePolicy: 'EXPLICIT' } })).id;
    orgId[ORG_B] = (await prisma.organization.create({ data: { name: ORG_B, slug: ORG_B } })).id;
    orgId[ORG_C] = (await prisma.organization.create({ data: { name: ORG_C, slug: ORG_C } })).id;
    await prisma.organizationModuleGrant.createMany({
        data: [
            { organizationId: orgId[ORG_A], module: 'CRM' },
            { organizationId: orgId[ORG_C], module: 'CRM' },
        ],
    });
    await prisma.tenant.create({ data: { id: T1, name: T1, slug: T1, organizationId: orgId[ORG_A] } });
    await prisma.tenant.create({ data: { id: T2, name: T2, slug: T2, organizationId: orgId[ORG_B] } });
    await prisma.tenant.create({ data: { id: T3, name: T3, slug: T3, organizationId: orgId[ORG_C] } });
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `cqcd-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CQCD ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.manager, role: Role.ADMIN },
            { tenantId: T1, userId: user.seller, role: Role.EDITOR },
            { tenantId: T2, userId: user.owner2, role: Role.OWNER },
            { tenantId: T3, userId: user.owner3, role: Role.OWNER },
        ],
    });
});

afterEach(() => {
    mockDispatchActive = true;
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.crmCampaignDelivery.deleteMany(inTenants);
    await prisma.crmMarketingSinkMessage.deleteMany(inTenants);
    await prisma.crmMarketingSinkEntry.deleteMany(inTenants);
    await prisma.crmMarketingSinkAccount.deleteMany(inTenants);
    await prisma.crmMarketingDispatchState.deleteMany(inTenants);
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
    await prisma.crmCampaignTestSend.deleteMany(inTenants);
    await prisma.crmCampaignRecipient.deleteMany(inTenants);
    await prisma.crmCampaignDecision.deleteMany(inTenants);
    await prisma.crmCampaignRevision.deleteMany(inTenants);
    await prisma.crmCampaign.deleteMany(inTenants);
    await prisma.crmSegment.deleteMany(inTenants);
    await prisma.crmListSubscription.deleteMany(inTenants);
    await prisma.crmMarketingList.deleteMany(inTenants);
    await prisma.crmSuppression.deleteMany({ where: { tenantId: { in: TENANTS }, liftsId: { not: null } } });
    await prisma.crmSuppression.deleteMany(inTenants);
    await prisma.crmConsentEvent.deleteMany(inTenants);
    await prisma.crmIntakeSubmission.deleteMany(inTenants);
    await prisma.crmIntakeFormVersion.deleteMany(inTenants);
    await prisma.crmIntakeForm.deleteMany(inTenants);
    await prisma.crmTimelineEvent.deleteMany(inTenants);
    await prisma.crmLead.deleteMany(inTenants);
    await prisma.crmAccountPerson.deleteMany(inTenants);
    await prisma.crmPerson.deleteMany(inTenants);
    await prisma.crmAccount.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    const userIds = Object.values(user);
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describe('sending a campaign', () => {
    it('a form sent in after a withdrawal brings nobody back, in CRM or at the sink', async () => {
        const { purposeKey, people, campaign, revisionId } = await approvedCampaign(901, 2);
        const form = await consentForm(purposeKey);
        const [leaver] = people;
        await recordCrmConsentWithdrawal(await seller(), { channel: 'EMAIL', value: address(leaver.n), purposeKey, code: 'UNSUBSCRIBED' });
        await grant(form, address(leaver.n));
        await pump(T1);
        const recipient = await prisma.crmCampaignRecipient.findFirstOrThrow({ where: { tenantId: T1, campaignId: campaign.id, personId: leaver.id } });
        const kinds = await prisma.crmMarketingSinkEntry.findMany({
            where: { tenantId: T1, contactHash: recipient.contactHash! },
            orderBy: { sequence: 'asc' },
            select: { kind: true },
        });
        expect(kinds.map((k) => k.kind)).toEqual(['GRANTED', 'WITHDRAWN', 'GRANTED']);

        const asked = await runInTenantContext(await marketer(), (db) =>
            submitCampaignMessageToSinkInTx(db, T1, {
                deliveryKey: `later-form-${SUITE}`,
                campaignId: campaign.id,
                revisionId,
                purposeKey,
                language: 'bg',
                contactHash: recipient.contactHash!,
                testUserId: null,
                renderedHash: campaignHashOf('later-form'),
            }),
        );
        expect(asked).toEqual({ kind: 'REFUSED', code: 'WITHDRAWN_AT_PROVIDER' });

        await start(campaign.id, campaign.version);
        await drain(T1);
        const mine = (await deliveriesOf(campaign.id)).map((d) => [d.status, d.outcomeCode]);
        expect(mine).toHaveLength(2);
        expect(mine).toEqual(expect.arrayContaining([['ACCEPTED', null], ['SKIPPED', 'WITHDRAWN_FOR_PURPOSE']]));
    });

    it('sends to seven of ten after a later withdrawal and a restore from before it, held until a person releases it', async () => {
        const { purposeKey, people, campaign, revisionId } = await approvedCampaign(1, 10, [1, 2]);
        const recipients = await prisma.crmCampaignRecipient.findMany({ where: { tenantId: T1, campaignId: campaign.id }, orderBy: { position: 'asc' } });
        expect(recipients).toHaveLength(10);
        const eligible = recipients.filter((r) => r.decision === 'ELIGIBLE');
        expect(eligible).toHaveLength(8);
        expect(recipients.filter((r) => r.decision === 'SUPPRESSED')).toHaveLength(2);
        // The last eligible recipient withdraws after the freeze, before dispatch reaches them.
        const leaver = eligible[eligible.length - 1];
        const leaverNumber = people.find((p) => p.id === leaver.personId)!.n;
        const stoppedHashes = recipients.filter((r) => r.decision === 'SUPPRESSED').map((r) => r.contactHash);

        // Starting is a person's step, never a seller's; the first batch hands three over.
        expect(
            await reasonOf(decideCrmCampaign(await seller(), campaign.id, { kind: 'START', expectedVersion: campaign.version, commandId: cmd('go') })),
        ).toMatchObject({ status: 403 });
        const started = await start(campaign.id, campaign.version);
        expect(started.status).toBe('SENDING');
        expect(await pump(T1)).toEqual([expect.objectContaining({ outcome: 'BATCH_SENT', accepted: 3, refused: 0, skipped: 0, more: true })]);

        // The backup: CRM as it stood before the withdrawal.
        const before = await backup(T1);

        await recordCrmConsentWithdrawal(await seller(), { channel: 'EMAIL', value: address(leaverNumber), purposeKey, code: 'UNSUBSCRIBED' });
        expect(await pump(T1)).toEqual([expect.objectContaining({ outcome: 'BATCH_SENT', accepted: 3, more: true })]);
        const stop = await prisma.crmMarketingSinkEntry.findFirstOrThrow({ where: { tenantId: T1, contactHash: leaver.contactHash!, kind: 'WITHDRAWN' } });
        expect(stop).toMatchObject({ originKind: 'CrmConsentEvent', purposeKey });
        const entriesBeforeRestore = await prisma.crmMarketingSinkEntry.count({ where: { tenantId: T1 } });
        expect(await sunk(campaign.id)).toHaveLength(6);

        // CRM is restored from the backup; the sink, the provider's own, is not.
        await restore(T1, before);
        expect(await prisma.crmConsentEvent.count({ where: { tenantId: T1, id: stop.originFactId } })).toBe(0);
        expect(await deliveriesOf(campaign.id)).toHaveLength(3);
        expect(await prisma.crmMarketingSinkEntry.count({ where: { tenantId: T1 } })).toBe(entriesBeforeRestore);
        expect(await sunk(campaign.id)).toHaveLength(6);

        // The sink keeps its own record: it refuses the withdrawn address whatever CRM now says.
        const asked = await runInTenantContext(await marketer(), (db) =>
            submitCampaignMessageToSinkInTx(db, T1, {
                deliveryKey: `probe-${SUITE}`,
                campaignId: campaign.id,
                revisionId,
                purposeKey,
                language: 'bg',
                contactHash: leaver.contactHash!,
                testUserId: null,
                renderedHash: campaignHashOf('probe'),
            }),
        );
        expect(asked).toEqual({ kind: 'REFUSED', code: 'WITHDRAWN_AT_PROVIDER' });

        // The restored queue resumes: CRM reads the sink back first, finds itself behind it, and holds.
        expect(await pump(T1)).toEqual([expect.objectContaining({ outcome: 'PAUSED', pauseCode: 'WORKSPACE_HELD', accepted: 0 })]);
        expect(await sunk(campaign.id)).toHaveLength(6);
        expect(await prisma.crmConsentEvent.findUniqueOrThrow({ where: { id: stop.originFactId } })).toMatchObject({
            kind: 'WITHDRAWN',
            source: 'PROVIDER_RECORD',
            purposeKey,
            contactHash: leaver.contactHash,
        });
        const afterHold = await deliveriesOf(campaign.id);
        expect(afterHold.map((d) => [d.status, d.reconciled])).toEqual([
            ['ACCEPTED', false],
            ['ACCEPTED', false],
            ['ACCEPTED', false],
            ['ACCEPTED', true],
            ['ACCEPTED', true],
            ['ACCEPTED', true],
        ]);
        let detail = await getCrmCampaignDetail(await marketer(), campaign.id);
        expect(detail.campaign.status).toBe('PAUSED');
        expect(detail.dispatch).toEqual({ held: true, stopped: false });
        expect(detail.can).toMatchObject({ resume: false, pause: false });
        expect(detail.deliveries).toEqual({ submitting: 0, accepted: 6, refused: 0, skipped: 0 });
        expect(detail.decisions[0]).toMatchObject({ kind: 'PAUSE', fromStatus: 'SENDING', toStatus: 'PAUSED', decidedByUserId: null, decisionCode: 'WORKSPACE_HELD' });

        const state = await readCrmMarketingDispatchState(await marketer());
        expect(state).toMatchObject({ held: true, holdCode: 'RESTORE_SUSPECTED', canRelease: true });
        expect(state.feedCursor).toBe(state.sinkHead);
        expect((await readCrmMarketingDispatchState(await approver())).canRelease).toBe(true);
        // A sales manager holding neither campaign key reads it too: the release names its version.
        const manager = await ctxOf(T1, user.owner, { campaigns_manage: false, campaigns_approve: false });
        expect(await readCrmMarketingDispatchState(manager)).toMatchObject({ held: true, canRelease: true });
        expect((await reasonOf(readCrmMarketingDispatchState(await seller()))).status).toBe(403);

        // Nothing resumes while held; only a person holding crm.team_manage releases, naming the version read.
        expect(
            await reasonOf(decideCrmCampaign(await marketer(), campaign.id, { kind: 'RESUME', expectedVersion: detail.campaign.version, commandId: cmd('res') })),
        ).toEqual({ status: 409, reason: 'CRM_MARKETING_DISPATCH_HELD' });
        expect(await reasonOf(releaseCrmMarketingDispatchHold(await seller(), { expectedVersion: state.version! }))).toEqual({
            status: 403,
            reason: 'CRM_TEAM_MANAGE_REQUIRED',
        });
        expect(await reasonOf(releaseCrmMarketingDispatchHold({ ...(await marketer()), apiKeyId: 'key-1' }, { expectedVersion: state.version! }))).toEqual({
            status: 403,
            reason: 'CRM_MARKETING_NEEDS_A_PERSON',
        });
        expect(await reasonOf(releaseCrmMarketingDispatchHold(await marketer(), { expectedVersion: state.version! - 1 }))).toMatchObject({
            status: 409,
            reason: 'CRM_STALE_VERSION',
        });
        const latest = await readCrmMarketingDispatchState(await marketer());
        const released = await releaseCrmMarketingDispatchHold(await marketer(), { expectedVersion: latest.version! });
        expect(released).toMatchObject({ held: false, holdCode: null, releasedByUserId: user.manager, canRelease: false });
        expect(await reasonOf(releaseCrmMarketingDispatchHold(await marketer(), { expectedVersion: released.version! }))).toEqual({
            status: 409,
            reason: 'CRM_MARKETING_NOT_HELD',
        });

        // Releasing sends nothing: the campaign waits for a person to resume it.
        expect(await pump(T1)).toEqual([]);
        expect(await sunk(campaign.id)).toHaveLength(6);
        detail = await getCrmCampaignDetail(await marketer(), campaign.id);
        expect(detail.can).toMatchObject({ resume: true });
        const resumed = await decideCrmCampaign(await marketer(), campaign.id, {
            kind: 'RESUME',
            expectedVersion: detail.campaign.version,
            commandId: cmd('res'),
        });
        expect(resumed.campaign.status).toBe('SENDING');
        const runs = await drain(T1);
        expect(runs[runs.length - 1]).toMatchObject({ outcome: 'COMPLETED' });

        // Seven distinct sends, none to the withdrawn or the suppressed, none twice; the report reconciles to the ten frozen.
        const sent = await sunk(campaign.id);
        expect(sent).toHaveLength(7);
        expect(new Set(sent.map((m) => m.contactHash)).size).toBe(7);
        expect(new Set(sent.map((m) => m.deliveryKey)).size).toBe(7);
        expect(sent.some((m) => m.contactHash === leaver.contactHash)).toBe(false);
        expect(sent.some((m) => stoppedHashes.includes(m.contactHash))).toBe(false);
        const settled = await deliveriesOf(campaign.id);
        expect(settled).toHaveLength(8);
        expect(settled.filter((d) => d.status === 'ACCEPTED')).toHaveLength(7);
        expect(settled.filter((d) => d.status !== 'ACCEPTED').map((d) => [d.status, d.outcomeCode, d.contactHash])).toEqual([
            ['SKIPPED', 'WITHDRAWN_FOR_PURPOSE', leaver.contactHash],
        ]);
        for (const d of settled) expect(d.deliveryKey).toBe(campaignDeliveryKey(T1, campaign.id, d.recipientId, revisionId));
        detail = await getCrmCampaignDetail(await marketer(), campaign.id);
        expect(detail.campaign.status).toBe('SENT');
        expect(detail.deliveries).toEqual({ submitting: 0, accepted: 7, refused: 0, skipped: 1 });
        expect(detail.audience).toMatchObject({ recipientCount: 10, eligibleCount: 8 });
        expect(detail.decisions[0]).toMatchObject({ kind: 'COMPLETE', fromStatus: 'SENDING', toStatus: 'SENT', decidedByUserId: null });

        // A retried event, after the fact, sends nothing.
        const last = await prisma.moduleOutboxEvent.findFirstOrThrow({
            where: { tenantId: T1, entityId: campaign.id, jobName: 'crm-campaign-dispatch' },
            orderBy: { createdAt: 'desc' },
        });
        expect(
            await runCrmCampaignDispatch({ tenantId: T1, outboxEventId: last.id, entityType: 'CrmCampaign', entityId: campaign.id, policyRevision: last.policyRevision }),
        ).toMatchObject({ outcome: 'ALREADY_CONSUMED', accepted: 0 });
        expect(await sunk(campaign.id)).toHaveLength(7);
    });

    it('settles a cancelled campaign: what was handed over stays sent, and nothing else leaves', async () => {
        // A worker claimed three and died after handing one to the sink.
        const a = await approvedCampaign(31, 5);
        const startedA = await start(a.campaign.id, a.campaign.version);
        const claim = await prisma.crmCampaignRecipient.findMany({
            where: { tenantId: T1, campaignId: a.campaign.id, decision: 'ELIGIBLE' },
            orderBy: { position: 'asc' },
            take: 3,
        });
        await asAppUser(T1, async (tx) => {
            for (const r of claim) {
                await tx.$executeRawUnsafe(
                    `INSERT INTO "CrmCampaignDelivery" ("id","tenantId","campaignId","recipientId","revisionId","deliveryKey","language","contactHash","status","claimedAt")
                     VALUES ($1,$2,$3,$4,$5,$6,'bg',$7,'SUBMITTING',now())`,
                    randomUUID(),
                    T1,
                    a.campaign.id,
                    r.id,
                    a.revisionId,
                    campaignDeliveryKey(T1, a.campaign.id, r.id, a.revisionId),
                    r.contactHash,
                );
            }
        });
        await runInTenantContext(await marketer(), (db) =>
            submitCampaignMessageToSinkInTx(db, T1, {
                deliveryKey: campaignDeliveryKey(T1, a.campaign.id, claim[0].id, a.revisionId),
                campaignId: a.campaign.id,
                revisionId: a.revisionId,
                purposeKey: a.purposeKey,
                language: 'bg',
                contactHash: claim[0].contactHash!,
                testUserId: null,
                renderedHash: campaignHashOf('handed-over'),
            }),
        );
        const cancelled = await decideCrmCampaign(await marketer(), a.campaign.id, {
            kind: 'CANCEL',
            expectedVersion: startedA.version,
            commandId: cmd('cnl'),
            code: 'CONTENT_ERROR',
        });
        expect(cancelled.campaign.status).toBe('CANCELLED');
        const runs = await drain(T1);
        expect(runs.map((r) => r.outcome)).toContain('CANCELLED_SETTLED');
        const order = claim.map((r) => r.id);
        const settledA = (await deliveriesOf(a.campaign.id)).sort((x, y) => order.indexOf(x.recipientId) - order.indexOf(y.recipientId));
        expect(settledA.map((d) => [d.recipientId, d.status, d.outcomeCode, d.reconciled])).toEqual([
            [claim[0].id, 'ACCEPTED', null, true],
            [claim[1].id, 'SKIPPED', 'CAMPAIGN_CANCELLED', false],
            [claim[2].id, 'SKIPPED', 'CAMPAIGN_CANCELLED', false],
        ]);
        expect(await sunk(a.campaign.id)).toHaveLength(1);
        expect((await getCrmCampaignDetail(await marketer(), a.campaign.id)).deliveries).toEqual({ submitting: 0, accepted: 1, refused: 0, skipped: 2 });

        // A cancellation racing a running batch: whichever wins, every message the sink holds is an accepted delivery, once.
        const b = await approvedCampaign(41, 6);
        const startedB = await start(b.campaign.id, b.campaign.version);
        const queued = (await publish(T1)).filter((q) => q.jobName === 'crm-campaign-dispatch' && q.payload.entityId === b.campaign.id);
        expect(queued).toHaveLength(1);
        const [cancel] = await Promise.allSettled([
            decideCrmCampaign(await marketer(), b.campaign.id, { kind: 'CANCEL', expectedVersion: startedB.version, commandId: cmd('cnl'), code: 'OTHER' }),
            runCrmCampaignDispatch(queued[0].payload, { batchSize: 6 }),
        ]);
        await drain(T1);
        const status = (await prisma.crmCampaign.findUniqueOrThrow({ where: { id: b.campaign.id } })).status;
        expect(cancel.status === 'fulfilled' ? 'CANCELLED' : 'SENT').toBe(status);
        const settledB = await deliveriesOf(b.campaign.id);
        expect(settledB.filter((d) => d.status === 'SUBMITTING')).toEqual([]);
        const sentB = await sunk(b.campaign.id);
        expect(new Set(sentB.map((m) => m.deliveryKey)).size).toBe(sentB.length);
        expect(sentB.map((m) => m.deliveryKey).sort()).toEqual(
            settledB
                .filter((d) => d.status === 'ACCEPTED')
                .map((d) => d.deliveryKey)
                .sort(),
        );
        if (status === 'CANCELLED') {
            expect(settledB.filter((d) => d.status === 'SKIPPED').every((d) => d.outcomeCode === 'CAMPAIGN_CANCELLED')).toBe(true);
            expect(await prisma.crmCampaignRecipient.count({ where: { campaignId: b.campaign.id, decision: 'ELIGIBLE', delivery: { is: null } } })).toBe(
                6 - settledB.length,
            );
        } else {
            expect(sentB).toHaveLength(6);
        }
        expect(await drain(T1)).toEqual([]);
    });

    it('pauses for a person and for the brake, and starts or resumes nothing while sending is switched off', async () => {
        const c = await approvedCampaign(51, 4);
        mockDispatchActive = false;
        expect(await reasonOf(start(c.campaign.id, c.campaign.version))).toEqual({ status: 409, reason: 'CRM_CAMPAIGN_DISPATCH_STOPPED' });
        let detail = await getCrmCampaignDetail(await marketer(), c.campaign.id);
        expect(detail.dispatch).toEqual({ held: false, stopped: true });
        expect(detail.can).toMatchObject({ start: false });
        expect(detail.deliveries).toBeNull();
        mockDispatchActive = true;

        const started = await start(c.campaign.id, c.campaign.version);
        // A person pauses before the first batch: the queued event sends nothing.
        const paused = await decideCrmCampaign(await approver(), c.campaign.id, { kind: 'PAUSE', expectedVersion: started.version, commandId: cmd('pse') });
        expect(paused).toMatchObject({ campaign: { status: 'PAUSED' }, decision: { kind: 'PAUSE', decisionCode: 'BY_PERSON', decidedByUserId: user.owner } });
        expect(await pump(T1)).toEqual([expect.objectContaining({ outcome: 'NOT_SENDING', accepted: 0 })]);
        expect(await sunk(c.campaign.id)).toEqual([]);

        // Resumed, then the brake goes on before the batch runs: dispatch pauses the campaign itself.
        await decideCrmCampaign(await marketer(), c.campaign.id, { kind: 'RESUME', expectedVersion: paused.campaign.version, commandId: cmd('res') });
        mockDispatchActive = false;
        expect(await pump(T1)).toEqual([expect.objectContaining({ outcome: 'PAUSED', pauseCode: 'DISPATCH_STOPPED' })]);
        expect(await sunk(c.campaign.id)).toEqual([]);
        expect(
            await reasonOf(decideCrmCampaign(await marketer(), c.campaign.id, { kind: 'RESUME', expectedVersion: await versionOf(c.campaign.id), commandId: cmd('res') })),
        ).toEqual({ status: 409, reason: 'CRM_CAMPAIGN_DISPATCH_STOPPED' });
        detail = await getCrmCampaignDetail(await marketer(), c.campaign.id);
        expect(detail.can).toMatchObject({ resume: false, cancel: true });
        mockDispatchActive = true;

        await decideCrmCampaign(await marketer(), c.campaign.id, { kind: 'RESUME', expectedVersion: await versionOf(c.campaign.id), commandId: cmd('res') });
        const runs = await drain(T1, 10);
        expect(runs[runs.length - 1]).toMatchObject({ outcome: 'COMPLETED', accepted: 4 });
        expect(await sunk(c.campaign.id)).toHaveLength(4);
        expect((await getCrmCampaignDetail(await marketer(), c.campaign.id)).decisions.map((d) => [d.kind, d.decisionCode]).slice(0, 4)).toEqual([
            ['COMPLETE', null],
            ['RESUME', null],
            ['PAUSE', 'DISPATCH_STOPPED'],
            ['RESUME', null],
        ]);
    });

    it('keeps each workspace to its own sink, hold and deliveries, and the database refuses every rewrite', async () => {
        // The campaign with a suppressed recipient: when the cancellation above loses its race, a second
        // campaign is SENT too, and an unordered pick of either made the forged insert below select nothing.
        const t1Campaign = await prisma.crmCampaign.findFirstOrThrow({
            where: { tenantId: T1, status: 'SENT', recipients: { some: { decision: 'SUPPRESSED' } } },
            orderBy: { createdAt: 'asc' },
        });
        const delivery = await prisma.crmCampaignDelivery.findFirstOrThrow({ where: { tenantId: T1, campaignId: t1Campaign.id, status: 'ACCEPTED' } });

        // Another workspace with CRM reads its own state, untouched; a workspace without CRM reads nothing.
        const other = await ctxOf(T3, user.owner3);
        expect(await readCrmMarketingDispatchState(other)).toMatchObject({ held: false, sinkHead: 0, feedCursor: 0, version: null });
        expect(await reasonOf(releaseCrmMarketingDispatchHold(other, { expectedVersion: 1 }))).toEqual({ status: 409, reason: 'CRM_MARKETING_NOT_HELD' });
        expect((await reasonOf(readCrmMarketingDispatchState(await ctxOf(T2, user.owner2)))).status).toBe(404);
        const t3Sees = await asAppUser(T3, (tx) =>
            tx.$queryRawUnsafe<Array<{ deliveries: number; entries: number; messages: number; states: number }>>(
                `SELECT (SELECT count(*)::int FROM "CrmCampaignDelivery") AS deliveries,
                        (SELECT count(*)::int FROM "CrmMarketingSinkEntry") AS entries,
                        (SELECT count(*)::int FROM "CrmMarketingSinkMessage") AS messages,
                        (SELECT count(*)::int FROM "CrmMarketingDispatchState") AS states`,
            ),
        );
        expect(t3Sees).toEqual([{ deliveries: 0, entries: 0, messages: 0, states: 0 }]);
        const t1Sees = await asAppUser(T1, (tx) => tx.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM "CrmCampaignDelivery"`));
        expect(t1Sees[0].n).toBeGreaterThan(0);
        // T1's event run as T3's finds nothing to send.
        const event = await prisma.moduleOutboxEvent.findFirstOrThrow({ where: { tenantId: T1, jobName: 'crm-campaign-dispatch' } });
        expect(
            await runCrmCampaignDispatch({ tenantId: T3, outboxEventId: event.id, entityType: 'CrmCampaign', entityId: t1Campaign.id, policyRevision: event.policyRevision }),
        ).toMatchObject({ outcome: 'ALREADY_CONSUMED', accepted: 0 });

        // An opt-out push applied once tells the sink nothing again; one naming something that is not a fact,
        // or a fact that is gone, pushes nothing and is still consumed; a number's facts are never pushed.
        const pushed = await prisma.moduleOutboxEvent.findFirstOrThrow({
            where: { tenantId: T1, jobName: 'crm-marketing-optout-push', consumedAt: { not: null } },
        });
        const payloadOf = (e: { id: string; entityType: string; entityId: string; policyRevision: number }): ModuleEventJobPayload => ({
            tenantId: T1,
            outboxEventId: e.id,
            entityType: e.entityType,
            entityId: e.entityId,
            policyRevision: e.policyRevision,
        });
        expect(await applyCrmMarketingOptOutPush(payloadOf(pushed))).toEqual({ outcome: 'ALREADY_CONSUMED', pushed: 0 });
        const owner = await ctxOf(T1, user.owner);
        const before = await prisma.moduleOutboxEvent.count({ where: { tenantId: T1 } });
        const strays = await runInTenantContext(owner, async (db) => {
            await appendOptOutPushInTx(db, owner, { entityType: 'CrmSuppression', entityId: randomUUID(), channel: 'PHONE' });
            return [
                // No contract names this record, so the writer refuses it; written as a row an
                // older build might have left, it reaches the consumer, which must refuse it too.
                await db.moduleOutboxEvent.create({
                    data: {
                        tenantId: T1,
                        module: 'CRM',
                        jobName: 'crm-marketing-optout-push',
                        entityType: 'CrmPerson',
                        entityId: delivery.id,
                        policyRevision: MODULE_POLICY_REVISION,
                    },
                    select: { id: true },
                }),
                await appendModuleEvent(db, owner, { owner: 'CRM', jobName: 'crm-marketing-optout-push', entityType: 'CrmSuppression', entityId: randomUUID() }),
            ];
        });
        expect(await prisma.moduleOutboxEvent.count({ where: { tenantId: T1 } })).toBe(before + 2);
        const published = await publish(T1);
        expect(published.map((q) => q.payload.outboxEventId).sort()).toEqual(strays.map((e) => e.id).sort());
        const entriesBefore = await prisma.crmMarketingSinkEntry.count({ where: { tenantId: T1 } });
        const outcomes = [];
        for (const id of strays.map((e) => e.id)) {
            const q = published.find((x) => x.payload.outboxEventId === id)!;
            outcomes.push(await applyCrmMarketingOptOutPush(q.payload));
            outcomes.push(await applyCrmMarketingOptOutPush(q.payload));
        }
        expect(outcomes.map((o) => o.outcome)).toEqual(['NOT_A_FACT', 'ALREADY_CONSUMED', 'NOT_FOUND', 'ALREADY_CONSUMED']);
        expect(await prisma.crmMarketingSinkEntry.count({ where: { tenantId: T1 } })).toBe(entriesBefore);

        // The database: a settled delivery, a sink entry, the cursor and the acknowledgement only move forward.
        expect(
            await dbRefusal(() => prisma.$executeRawUnsafe(`UPDATE "CrmCampaignDelivery" SET "status" = 'SKIPPED', "version" = "version" + 1 WHERE "id" = $1`, delivery.id)),
        ).toContain('CRM_CAMPAIGN_DELIVERY_SETTLED');
        expect(await dbRefusal(() => asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmCampaignDelivery" WHERE "id" = $1`, delivery.id)))).toMatch(
            /permission denied/,
        );
        expect(
            await dbRefusal(() =>
                asAppUser(T1, (tx) =>
                    tx.$executeRawUnsafe(
                        `INSERT INTO "CrmCampaignDelivery" ("id","tenantId","campaignId","recipientId","revisionId","deliveryKey","language","contactHash","status","claimedAt")
                         SELECT $1, "tenantId", "campaignId", "id", $2, $3, "language", "contactHash", 'SUBMITTING', now()
                           FROM "CrmCampaignRecipient" WHERE "campaignId" = $4 AND "decision" = 'SUPPRESSED' LIMIT 1`,
                        randomUUID(),
                        delivery.revisionId,
                        `forged-${SUITE}`,
                        t1Campaign.id,
                    ),
                ),
            ),
        ).toContain('CRM_CAMPAIGN_DELIVERY');
        const entry = await prisma.crmMarketingSinkEntry.findFirstOrThrow({ where: { tenantId: T1 } });
        expect(await dbRefusal(() => prisma.$executeRawUnsafe(`UPDATE "CrmMarketingSinkEntry" SET "kind" = 'GRANTED' WHERE "id" = $1`, entry.id))).toContain(
            'CRM_SINK_ENTRY_WRITTEN_ONCE',
        );
        expect(await dbRefusal(() => prisma.$executeRawUnsafe(`UPDATE "CrmMarketingSinkAccount" SET "ackedSequence" = 0 WHERE "tenantId" = $1`, T1))).toContain(
            'CRM_SINK_ACCOUNT_FORWARD',
        );
        expect(
            await dbRefusal(() =>
                prisma.$executeRawUnsafe(`UPDATE "CrmMarketingDispatchState" SET "feedCursor" = 0, "version" = "version" + 1 WHERE "tenantId" = $1`, T1),
            ),
        ).toContain('CRM_MARKETING_DISPATCH_STATE_CURSOR');
        expect(
            await dbRefusal(() =>
                prisma.$executeRawUnsafe(`UPDATE "CrmMarketingDispatchState" SET "holdCode" = 'RESTORE_SUSPECTED', "heldAt" = now() WHERE "tenantId" = $1`, T1),
            ),
        ).toContain('CRM_MARKETING_DISPATCH_STATE_VERSION');
    });
});
