/**
 * P09.3a — CRM: A CAMPAIGN'S DELIVERY OUTCOMES (Inflect Business), against
 * the real database with row-level security live, with the simulated mail
 * sink reporting events as a provider would.
 *
 * The rules this part carries: each event the sink reports is recorded once,
 * by the sink's own id, however many runs read it at once and however often
 * it is read again; a hard bounce or a complaint stops the address and an
 * unsubscribe withdraws consent for the message's purpose, each pushed to the
 * sink's own record, and an event about a test send changes nothing; a late
 * event never overrides a later decision (a lift, a new grant); a message's
 * outcome is read from every event recorded about it, in any order; dispatch
 * records what the sink reported before every batch, and sends nothing while
 * more wait than one run records; after a restore an event CRM forgot is
 * recorded again and stops nobody twice; the report counts every recipient
 * of the frozen audience once and says whether it adds up; the database
 * refuses a rewritten event or a stop or withdrawal of the wrong shape; and
 * another workspace, or one without CRM, reads and records nothing.
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role, type CrmMarketingEventKind } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import { createCrmIntakeForm, publishCrmIntakeForm } from '@/app-layer/usecases/crm/intake-forms';
import { submitCrmIntake } from '@/app-layer/usecases/crm/intake-public';
import { readCrmConsentEligibility } from '@/app-layer/usecases/crm/consent';
import { createCrmPerson } from '@/app-layer/usecases/crm/people';
import { addConsentedCrmListSubscriptions, createCrmMarketingList } from '@/app-layer/usecases/crm/marketing-lists';
import { liftCrmSuppression, recordCrmSuppression } from '@/app-layer/usecases/crm/marketing-suppressions';
import { createCrmCampaign } from '@/app-layer/usecases/crm/marketing-campaigns';
import { reviseCrmCampaign, sendCrmCampaignTest } from '@/app-layer/usecases/crm/campaign-revisions';
import { decideCrmCampaign, freezeCrmCampaignAudience } from '@/app-layer/usecases/crm/campaign-decisions';
import {
    readCrmMarketingDispatchState,
    reconcileMarketingSink,
    releaseCrmMarketingDispatchHold,
    runCrmCampaignDispatch,
    type CrmCampaignDispatchRun,
} from '@/app-layer/usecases/crm/campaign-dispatch';
import {
    applyCrmMarketingSinkEvents,
    deliveryEventFactId,
    getCrmCampaignDeliveryReport,
    ingestMarketingSinkEvents,
    reportMarketingSinkEvents,
} from '@/app-layer/usecases/crm/campaign-outcomes';
import { addressHintOf } from '@/lib/crm/marketing-audience';
import { dispatchModuleOutbox } from '@/app-layer/jobs/module-outbox-dispatch';
import { executorRegistry } from '@/app-layer/jobs/executor-registry';
import type { ModuleEventJobPayload } from '@/app-layer/automation/module-outbox';

/** How many events dispatch records before a batch; the job keeps its own default. */
let mockRunMax = 500;
jest.mock('@/app-layer/usecases/crm/campaign-outcomes', () => {
    const mocked = { ...jest.requireActual('@/app-layer/usecases/crm/campaign-outcomes') };
    // A getter, read when dispatch runs: a spread would copy the value once.
    Object.defineProperty(mocked, 'CRM_SINK_EVENT_RUN_MAX', {
        enumerable: true,
        get: () => mockRunMax,
    });
    return mocked;
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

/** Digits only, so no fixture name can spell a word another suite matches on. */
const SUITE = randomUUID().replace(/[^0-9]/g, '').slice(0, 8).padEnd(8, '0');
const ORG_A = `cqco-a-${SUITE}`;
const ORG_B = `cqco-b-${SUITE}`;
const ORG_C = `cqco-c-${SUITE}`;
/** CRM alone (EXPLICIT policy, CRM granted). */
const T1 = `cqco-t1-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T2 = `cqco-t2-${SUITE}`;
/** Another organization's workspace holding CRM. */
const T3 = `cqco-t3-${SUITE}`;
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

/** The ADMIN prepares, starts, lifts and releases: a marketer and a sales manager. */
const marketer = () => ctxOf(T1, user.manager);
/** The OWNER approves, here holding only the approval key. */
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
const address = (n: number) => `buyer${n}-${SUITE}@outcomes.example.test`;
const hours = (n: number) => new Date(Date.now() - n * 3_600_000);

const MESSAGE = {
    subjectBg: 'Новини за {{first_name|приятели}}',
    subjectEn: 'News for {{first_name|friends}}',
    bodyBg: 'Здравейте, {{full_name|приятели}}.\n\nОтписване: {{unsubscribe_link}}',
    bodyEn: 'Hello, {{full_name|friends}}.\n\nUnsubscribe: {{unsubscribe_link}}',
};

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

/** Run the opt-out pushes among published jobs, as the worker would. */
async function runPushes(queued: Queued[]): Promise<void> {
    for (const q of queued.filter((x) => x.jobName === 'crm-marketing-optout-push')) {
        expect(await executorRegistry.execute('crm-marketing-optout-push', q.payload)).toMatchObject({ success: true });
    }
}

/**
 * Publish the outbox and run what it holds, as the worker would: the
 * sink-event reads (unless `events` is false, to show that dispatch reads them
 * itself), then every opt-out push, those the reads asked for included, then
 * each campaign's dispatch batch.
 */
async function pump(tenantId: string, options: { batchSize?: number; events?: boolean } = {}): Promise<CrmCampaignDispatchRun[]> {
    const queued = await publish(tenantId);
    if (options.events !== false) {
        for (const q of queued.filter((x) => x.jobName === 'crm-marketing-sink-events')) {
            expect(await executorRegistry.execute('crm-marketing-sink-events', q.payload)).toMatchObject({ success: true });
        }
        queued.push(...(await publish(tenantId)));
    }
    await runPushes(queued);
    const runs: CrmCampaignDispatchRun[] = [];
    for (const q of queued.filter((x) => x.jobName === 'crm-campaign-dispatch')) {
        runs.push(await runCrmCampaignDispatch(q.payload, { batchSize: options.batchSize ?? 3 }));
    }
    return runs;
}

/** Pump until no campaign asks for another batch. */
async function drain(tenantId: string, options: { batchSize?: number; events?: boolean } = {}): Promise<CrmCampaignDispatchRun[]> {
    const all: CrmCampaignDispatchRun[] = [];
    for (let i = 0; i < 20; i += 1) {
        const runs = await pump(tenantId, options);
        all.push(...runs);
        if (runs.length === 0) return all;
    }
    throw new Error('dispatch never settled');
}

/** `count` consented people numbered from `first` on one list, `stopped` of them suppressed. */
async function audience(first: number, count: number, stopped: number[] = []) {
    const purposeKey = `promo_${SUITE}_${++seq}`;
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
    for (let n = first; n < first + count; n += 1) {
        await createCrmPerson(await seller(), { fullName: `Купувач ${n}`, email: address(n), visibility: 'TEAM' });
        expect(
            await submitCrmIntake(published.form.publicId, {
                submissionKey: `sub-${randomUUID()}`,
                formVersion: 1,
                fields: { personName: 'Купувач Тестов', email: address(n) },
                consents: { [purposeKey]: true },
            }),
        ).toEqual({ status: 'RECEIVED' });
    }
    const list = await createCrmMarketingList(await marketer(), { label: `Оферти ${SUITE} ${++seq}`, purposeKey, defaultLanguage: 'bg' });
    expect((await addConsentedCrmListSubscriptions(await marketer(), list.id)).added).toBe(count);
    for (const n of stopped) await recordCrmSuppression(await marketer(), { address: address(n), code: 'REQUESTED' });
    return { purposeKey, listId: list.id };
}

/** An approved campaign over a list, frozen now; the sink hears of every grant and stop first. */
async function approvedCampaign(listId: string) {
    const c = await createCrmCampaign(await marketer(), { label: `Кампания ${SUITE} ${++seq}`, listId });
    const r = await reviseCrmCampaign(await marketer(), c.id, { ...MESSAGE, expectedVersion: c.version, commandId: cmd('rev') });
    const f = await freezeCrmCampaignAudience(await marketer(), c.id, { expectedVersion: r.campaign.version, commandId: cmd('frz') });
    await sendCrmCampaignTest(await marketer(), c.id, { language: 'bg', commandId: cmd('tst') });
    await sendCrmCampaignTest(await marketer(), c.id, { language: 'en', commandId: cmd('tst') });
    const s = await decideCrmCampaign(await marketer(), c.id, { kind: 'SUBMIT', expectedVersion: f.campaign.version, commandId: cmd('sub') });
    const a = await decideCrmCampaign(await approver(), c.id, { kind: 'APPROVE', expectedVersion: s.campaign.version, commandId: cmd('apr') });
    await pump(T1);
    return a.campaign;
}

const start = async (campaignId: string, expectedVersion: number) =>
    (await decideCrmCampaign(await marketer(), campaignId, { kind: 'START', expectedVersion, commandId: cmd('go') })).campaign;

/** The sink message each address of a campaign was sent, by number, and its test send. */
async function messagesOf(campaignId: string): Promise<{ byNumber: (n: number) => string; test: string }> {
    const rows = await prisma.crmMarketingSinkMessage.findMany({ where: { tenantId: T1, campaignId }, select: { id: true, contactHash: true, testUserId: true } });
    const byHash = new Map(rows.filter((r) => r.contactHash !== null).map((r) => [r.contactHash as string, r.id]));
    return {
        byNumber: (n: number) => {
            const id = byHash.get(hashForLookup(`crm:email:${address(n)}`));
            if (!id) throw new Error(`no message to ${n}`);
            return id;
        },
        test: rows.find((r) => r.testUserId !== null)!.id,
    };
}

const recordOf = (providerEventId: string) =>
    prisma.crmCampaignDeliveryEvent.findFirstOrThrow({ where: { tenantId: T1, providerEventId } });

const stopsOn = (n: number) =>
    prisma.crmSuppression.findMany({ where: { tenantId: T1, contactHash: hashForLookup(`crm:email:${address(n)}`) }, orderBy: { occurredAt: 'asc' } });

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
const RESTORED_TABLES = ['CrmCampaignDeliveryEvent', 'CrmCampaignDelivery', 'CrmConsentEvent', 'CrmSuppression', 'CrmCampaignDecision', 'ModuleOutboxEvent'] as const;

async function backup(tenantId: string) {
    const ids: Record<string, string[]> = {};
    for (const table of RESTORED_TABLES) {
        ids[table] = (await prisma.$queryRawUnsafe<Array<{ id: string }>>(`SELECT "id" FROM "${table}" WHERE "tenantId" = $1`, tenantId)).map((r) => r.id);
    }
    const state = await prisma.crmMarketingDispatchState.findFirstOrThrow({ where: { tenantId } });
    return { ids, state };
}

/** Put CRM's rows back as they stood at the backup, as restoring the database would; the triggers do not run. */
async function restore(tenantId: string, b: Awaited<ReturnType<typeof backup>>): Promise<void> {
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        for (const table of RESTORED_TABLES) {
            await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = $1 AND NOT ("id" = ANY($2::text[]))`, tenantId, b.ids[table]);
        }
        await tx.crmMarketingDispatchState.updateMany({
            where: { tenantId },
            data: { feedCursor: b.state.feedCursor, lastSyncedAt: b.state.lastSyncedAt, version: b.state.version },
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
        const email = `cqco-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CQCO ${k}` } })).id;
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
    mockRunMax = 500;
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.crmCampaignDeliveryEvent.deleteMany(inTenants);
    await prisma.crmMarketingSinkEvent.deleteMany(inTenants);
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

/** The first campaign: six frozen, one suppressed at the freeze, five sent. */
let first: { campaignId: string; purposeKey: string; messages: Awaited<ReturnType<typeof messagesOf>> };

describe('recording what the sink reported', () => {
    it('records each event once, stops a bounced or complaining address, withdraws on an unsubscribe, and counts the report', async () => {
        const { purposeKey, listId } = await audience(1, 6, [6]);
        const campaign = await approvedCampaign(listId);
        expect(campaign.recipientCount).toBe(6);
        await start(campaign.id, campaign.version);
        expect((await drain(T1)).map((r) => r.outcome)).toEqual(['BATCH_SENT', 'COMPLETED']);
        const messages = await messagesOf(campaign.id);
        first = { campaignId: campaign.id, purposeKey, messages };

        // Before any event: five accepted and awaiting a result, one excluded, adding up to six.
        const before = await getCrmCampaignDeliveryReport(await marketer(), campaign.id);
        expect(before.buckets).toEqual({ excluded: 1, queued: 0, sending: 0, awaitingResult: 5, delivered: 0, failed: 0, notSent: 0 });
        expect(before).toMatchObject({ frozen: 6, eligible: 5, accepted: 5, reconciles: true });

        // The sink reports, out of order: a delivery after a hard bounce, and test-send events too.
        const report: Array<{ n: number | 'test'; kind: CrmMarketingEventKind }> = [
            { n: 1, kind: 'DELIVERED' },
            { n: 2, kind: 'HARD_BOUNCE' },
            { n: 2, kind: 'DELIVERED' },
            { n: 3, kind: 'SOFT_BOUNCE' },
            { n: 4, kind: 'DELIVERED' },
            { n: 4, kind: 'COMPLAINT' },
            { n: 5, kind: 'DELIVERED' },
            { n: 5, kind: 'UNSUBSCRIBED' },
            { n: 'test', kind: 'DELIVERED' },
            { n: 'test', kind: 'HARD_BOUNCE' },
        ];
        const ids = await reportMarketingSinkEvents(
            await marketer(),
            report.map((e) => ({ sinkMessageId: e.n === 'test' ? messages.test : messages.byNumber(e.n), kind: e.kind, occurredAt: new Date() })),
        );
        expect(ids).toHaveLength(10);

        // Two runs read the same events at once: each is recorded once.
        const runs = await Promise.all([ingestMarketingSinkEvents(await marketer()), ingestMarketingSinkEvents(await marketer())]);
        expect(runs[0].recorded + runs[1].recorded).toBe(10);
        expect(runs.every((r) => !r.more)).toBe(true);
        expect(await prisma.crmCampaignDeliveryEvent.count({ where: { tenantId: T1, campaignId: campaign.id } })).toBe(10);

        // The request the report asked for is one, and finds nothing new; applied again, it is consumed.
        const published = await publish(T1);
        await runPushes(published);
        const queued = published.filter((q) => q.jobName === 'crm-marketing-sink-events');
        expect(queued).toHaveLength(1);
        expect(await applyCrmMarketingSinkEvents(queued[0].payload)).toMatchObject({ outcome: 'NOTHING_NEW', recorded: 0 });
        expect(await executorRegistry.execute('crm-marketing-sink-events', queued[0].payload)).toMatchObject({ success: true });
        expect(await applyCrmMarketingSinkEvents(queued[0].payload)).toMatchObject({ outcome: 'ALREADY_CONSUMED' });

        // What each event did.
        const effects = await Promise.all(ids.map(async (id) => (await recordOf(id)).effect));
        expect(effects).toEqual([
            'RECORDED',
            'STOPPED',
            'RECORDED',
            'RECORDED',
            'RECORDED',
            'STOPPED',
            'RECORDED',
            'WITHDRAWN',
            'TEST_SEND',
            'TEST_SEND',
        ]);
        const bounce = await stopsOn(2);
        expect(bounce).toHaveLength(1);
        expect(bounce[0]).toMatchObject({
            id: deliveryEventFactId(T1, ids[1]),
            kind: 'SUPPRESSED',
            source: 'DELIVERY_EVENT',
            suppressionCode: 'HARD_BOUNCE',
            recordedByUserId: null,
            addressHint: addressHintOf(address(2)),
        });
        expect((await recordOf(ids[1])).effectFactId).toBe(bounce[0].id);
        expect(await stopsOn(4)).toEqual([expect.objectContaining({ suppressionCode: 'COMPLAINT', source: 'DELIVERY_EVENT' })]);
        const withdrawal = await prisma.crmConsentEvent.findFirstOrThrow({ where: { tenantId: T1, id: deliveryEventFactId(T1, ids[7]) } });
        expect(withdrawal).toMatchObject({ kind: 'WITHDRAWN', source: 'DELIVERY_EVENT', withdrawalCode: 'UNSUBSCRIBED', purposeKey, recordedByUserId: null });
        expect(await readCrmConsentEligibility(await seller(), { channel: 'EMAIL', value: address(5), purposeKey })).toMatchObject({ eligible: false });
        expect(await readCrmConsentEligibility(await seller(), { channel: 'EMAIL', value: address(1), purposeKey })).toMatchObject({ eligible: true });

        // Each stop and withdrawal reaches the sink's own record.
        await pump(T1);
        const pushed = await prisma.crmMarketingSinkEntry.findMany({
            where: { tenantId: T1, originFactId: { in: [bounce[0].id, deliveryEventFactId(T1, ids[5]), withdrawal.id] } },
        });
        expect(pushed.map((e) => e.kind).sort()).toEqual(['SUPPRESSED', 'SUPPRESSED', 'WITHDRAWN']);

        // A bounce reported again for the same address stops nobody twice.
        const [again] = await reportMarketingSinkEvents(await marketer(), [{ sinkMessageId: messages.byNumber(2), kind: 'HARD_BOUNCE', occurredAt: new Date() }]);
        expect((await ingestMarketingSinkEvents(await marketer())).effects.ALREADY_STOPPED).toBe(1);
        expect(await recordOf(again)).toMatchObject({ effect: 'ALREADY_STOPPED', effectFactId: bounce[0].id });
        expect(await stopsOn(2)).toHaveLength(1);

        // The report: every recipient once, adding up to the frozen six.
        const after = await getCrmCampaignDeliveryReport(await approver(), campaign.id);
        expect(after.buckets).toEqual({ excluded: 1, queued: 0, sending: 0, awaitingResult: 1, delivered: 3, failed: 1, notSent: 0 });
        expect(after).toMatchObject({ frozen: 6, accepted: 5, delayed: 1, complaints: 1, unsubscribes: 1, reconciles: true });
        expect(after.excludedBy.find((e) => e.reason === 'SUPPRESSED')).toEqual({ reason: 'SUPPRESSED', count: 1 });
        expect(after.events).toMatchObject({ stopped: 2, withdrawn: 1, pending: 0 });
        expect(Object.fromEntries(after.events.byKind.map((k) => [k.kind, k.count]))).toEqual({
            DELIVERED: 5,
            SOFT_BOUNCE: 1,
            HARD_BOUNCE: 3,
            COMPLAINT: 1,
            UNSUBSCRIBED: 1,
        });
        // Aggregates only: nothing in the report names a person, a message or an address.
        expect(JSON.stringify(after)).not.toMatch(/outcomes\.example\.test|sinkMessageId|contactHash|personId/);
    });

    it('never lets a late event override a later lift, and withdraws a late unsubscribe whatever a form said since', async () => {
        const { messages, purposeKey } = first;
        // A sales manager lifts the bounce stop; a bounce that happened before the lift arrives late.
        const [stop] = await stopsOn(2);
        await liftCrmSuppression(await marketer(), stop.id, { code: 'ADDRESS_VERIFIED' });
        const [late] = await reportMarketingSinkEvents(await marketer(), [{ sinkMessageId: messages.byNumber(2), kind: 'HARD_BOUNCE', occurredAt: hours(1) }]);
        await pump(T1);
        expect(await recordOf(late)).toMatchObject({ effect: 'LIFTED_SINCE' });
        expect((await stopsOn(2)).map((s) => s.kind)).toEqual(['SUPPRESSED', 'LIFTED']);

        // A bounce after the lift stops the address again.
        const [fresh] = await reportMarketingSinkEvents(await marketer(), [{ sinkMessageId: messages.byNumber(2), kind: 'HARD_BOUNCE', occurredAt: new Date() }]);
        await pump(T1);
        expect(await recordOf(fresh)).toMatchObject({ effect: 'STOPPED', effectFactId: deliveryEventFactId(T1, fresh) });
        expect((await stopsOn(2)).map((s) => s.kind)).toEqual(['SUPPRESSED', 'LIFTED', 'SUPPRESSED']);

        // An unsubscribe stands over a form sent in after it; one already in force is not written twice.
        const [stale, repeat] = await reportMarketingSinkEvents(await marketer(), [
            { sinkMessageId: messages.byNumber(1), kind: 'UNSUBSCRIBED', occurredAt: hours(2) },
            { sinkMessageId: messages.byNumber(5), kind: 'UNSUBSCRIBED', occurredAt: new Date() },
        ]);
        await pump(T1);
        expect(await recordOf(stale)).toMatchObject({ effect: 'WITHDRAWN', effectFactId: deliveryEventFactId(T1, stale) });
        expect(await recordOf(repeat)).toMatchObject({ effect: 'ALREADY_WITHDRAWN' });
        expect(await readCrmConsentEligibility(await seller(), { channel: 'EMAIL', value: address(1), purposeKey })).toMatchObject({
            eligible: false,
            reason: 'WITHDRAWN_FOR_PURPOSE',
        });
        expect(await prisma.crmConsentEvent.count({ where: { tenantId: T1, source: 'DELIVERY_EVENT' } })).toBe(2);
    });
});

describe('dispatch and the sink’s events', () => {
    let listId = '';
    let sent = '';

    it('records what the sink reported before a batch, and sends nothing while more wait than one run records', async () => {
        ({ listId } = await audience(11, 4));
        const a = await approvedCampaign(listId);
        sent = a.id;
        await start(a.id, a.version);
        await drain(T1);
        // A second campaign over the same people, frozen before the sink reports on the first.
        const b = await approvedCampaign(listId);
        expect(await prisma.crmCampaignRecipient.count({ where: { tenantId: T1, campaignId: b.id, decision: 'ELIGIBLE' } })).toBe(4);

        const messages = await messagesOf(a.id);
        await reportMarketingSinkEvents(await marketer(), [
            { sinkMessageId: messages.byNumber(11), kind: 'HARD_BOUNCE', occurredAt: new Date() },
            { sinkMessageId: messages.byNumber(12), kind: 'COMPLAINT', occurredAt: new Date() },
            { sinkMessageId: messages.byNumber(13), kind: 'DELIVERED', occurredAt: new Date() },
        ]);
        mockRunMax = 2;
        await start(b.id, b.version);
        // The event job is not run: dispatch reads the events itself, two per run.
        expect(await pump(T1, { events: false })).toEqual([expect.objectContaining({ outcome: 'EVENTS_PENDING', accepted: 0, more: true })]);
        expect(await prisma.crmCampaignDelivery.count({ where: { tenantId: T1, campaignId: b.id } })).toBe(0);
        const runs = await drain(T1, { events: false, batchSize: 4 });
        expect(runs.map((r) => r.outcome)).toEqual(['COMPLETED']);
        expect(runs[0]).toMatchObject({ accepted: 2, skipped: 2 });
        const skipped = await prisma.crmCampaignDelivery.findMany({ where: { tenantId: T1, campaignId: b.id, status: 'SKIPPED' } });
        expect(skipped.map((d) => d.outcomeCode)).toEqual(['SUPPRESSED', 'SUPPRESSED']);

        const reportB = await getCrmCampaignDeliveryReport(await marketer(), b.id);
        expect(reportB.buckets).toEqual({ excluded: 0, queued: 0, sending: 0, awaitingResult: 2, delivered: 0, failed: 0, notSent: 2 });
        expect(reportB.notSentBy.filter((n) => n.count > 0)).toEqual([{ code: 'SUPPRESSED', count: 2 }]);
        expect(reportB.reconciles).toBe(true);
    });

    it('records an event CRM forgot in a restore again, stopping nobody twice, and holds sending until a person releases it', async () => {
        const messages = await messagesOf(sent);
        await pump(T1);
        const before = await backup(T1);
        const [bounce] = await reportMarketingSinkEvents(await marketer(), [{ sinkMessageId: messages.byNumber(14), kind: 'HARD_BOUNCE', occurredAt: new Date() }]);
        await pump(T1);
        expect(await recordOf(bounce)).toMatchObject({ effect: 'STOPPED' });
        expect(await prisma.crmMarketingSinkEntry.count({ where: { tenantId: T1, originFactId: deliveryEventFactId(T1, bounce) } })).toBe(1);

        // CRM is restored from before the bounce was recorded; the sink, the provider's own, is not.
        await restore(T1, before);
        expect(await prisma.crmCampaignDeliveryEvent.count({ where: { tenantId: T1, providerEventId: bounce } })).toBe(0);
        expect(await stopsOn(14)).toHaveLength(0);

        // Reading the sink back writes the stop back under its own id and holds sending; the event is then recorded again.
        const reconciled = await reconcileMarketingSink(await marketer());
        expect(reconciled).toMatchObject({ restoreFound: true });
        expect((await readCrmMarketingDispatchState(await marketer())).held).toBe(true);
        const ingest = await ingestMarketingSinkEvents(await marketer());
        expect(ingest.effects.ALREADY_STOPPED).toBeGreaterThanOrEqual(1);
        expect(await recordOf(bounce)).toMatchObject({ effect: 'ALREADY_STOPPED', effectFactId: deliveryEventFactId(T1, bounce) });
        expect(await stopsOn(14)).toEqual([expect.objectContaining({ id: deliveryEventFactId(T1, bounce), kind: 'SUPPRESSED', source: 'PROVIDER_RECORD' })]);

        const state = await readCrmMarketingDispatchState(await marketer());
        await releaseCrmMarketingDispatchHold(await marketer(), { expectedVersion: state.version! });
        expect((await readCrmMarketingDispatchState(await marketer())).held).toBe(false);
    });
});

describe('who reads a delivery report', () => {
    it('is a marketer or an approver, of a frozen campaign', async () => {
        expect(await reasonOf(getCrmCampaignDeliveryReport(await seller(), first.campaignId))).toMatchObject({ status: 403 });
        expect(await reasonOf(getCrmCampaignDeliveryReport(await marketer(), 'cmp-none'))).toMatchObject({ status: 404 });
        const { listId } = await audience(21, 1);
        const draft = await createCrmCampaign(await marketer(), { label: `Чернова ${SUITE} ${++seq}`, listId });
        expect(await reasonOf(getCrmCampaignDeliveryReport(await marketer(), draft.id))).toEqual({ status: 409, reason: 'CRM_CAMPAIGN_NOT_FROZEN' });
    });
});

describe('another workspace, or one without CRM', () => {
    it('reads and records none of A’s events, and cannot report on A’s messages', async () => {
        const other = await ctxOf(T3, user.owner3);
        expect(await reasonOf(getCrmCampaignDeliveryReport(other, first.campaignId))).toMatchObject({ status: 404 });
        expect(await ingestMarketingSinkEvents(other)).toMatchObject({ recorded: 0, duplicates: 0, more: false });
        await expect(
            reportMarketingSinkEvents(other, [{ sinkMessageId: first.messages.byNumber(1), kind: 'DELIVERED', occurredAt: new Date() }]),
        ).rejects.toThrow();
        expect(await prisma.crmMarketingSinkEvent.count({ where: { tenantId: T3 } })).toBe(0);
        expect(await prisma.crmCampaignDeliveryEvent.count({ where: { tenantId: T3 } })).toBe(0);
        const seen = await asAppUser(T3, async (tx) => [
            await tx.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS "n" FROM "CrmMarketingSinkEvent"`),
            await tx.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS "n" FROM "CrmCampaignDeliveryEvent"`),
        ]);
        expect(seen.map((r) => r[0].n)).toEqual([0, 0]);
        const own = await asAppUser(T1, async (tx) => tx.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS "n" FROM "CrmCampaignDeliveryEvent"`));
        expect(own[0].n).toBeGreaterThan(0);

        const off = await ctxOf(T2, user.owner2);
        expect((await reasonOf(getCrmCampaignDeliveryReport(off, first.campaignId))).status).toBe(404);
    });
});

describe('the database', () => {
    it('refuses a rewritten event or record, a deletion, and a stop or withdrawal of the wrong shape', async () => {
        const [event] = await prisma.crmMarketingSinkEvent.findMany({ where: { tenantId: T1 }, take: 1 });
        const [record] = await prisma.crmCampaignDeliveryEvent.findMany({ where: { tenantId: T1 }, take: 1 });
        // The application holds no UPDATE; the table's owner meets the trigger.
        expect(
            await dbRefusal(() => asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmMarketingSinkEvent" SET "kind" = 'DELIVERED' WHERE "id" = $1`, event.id))),
        ).toMatch(/permission denied/);
        expect(
            await dbRefusal(() => asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmCampaignDeliveryEvent" SET "effect" = 'RECORDED' WHERE "id" = $1`, record.id))),
        ).toMatch(/permission denied/);
        expect(
            await dbRefusal(() => prisma.$executeRawUnsafe(`UPDATE "CrmMarketingSinkEvent" SET "kind" = 'DELIVERED' WHERE "id" = $1`, event.id)),
        ).toMatch(/CRM_WRITTEN_ONCE/);
        expect(
            await dbRefusal(() => prisma.$executeRawUnsafe(`UPDATE "CrmCampaignDeliveryEvent" SET "effect" = 'RECORDED' WHERE "id" = $1`, record.id)),
        ).toMatch(/CRM_WRITTEN_ONCE/);
        expect(
            await dbRefusal(() => asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmCampaignDeliveryEvent" WHERE "id" = $1`, record.id))),
        ).toMatch(/permission denied/);
        expect(
            await dbRefusal(() =>
                asAppUser(T1, (tx) =>
                    tx.$executeRawUnsafe(
                        `INSERT INTO "CrmCampaignDeliveryEvent" ("id", "tenantId", "providerEventId", "sinkMessageId", "campaignId", "kind", "occurredAt", "effect")
                         VALUES ($1, $2, $3, $4, $5, 'HARD_BOUNCE', now(), 'RECORDED')`,
                        `cde-${SUITE}`,
                        T1,
                        `evt-${SUITE}`,
                        event.sinkMessageId,
                        first.campaignId,
                    ),
                ),
            ),
        ).toMatch(/CrmCampaignDeliveryEvent_shape/);
        expect(
            await dbRefusal(() =>
                asAppUser(T1, (tx) =>
                    tx.$executeRawUnsafe(
                        `INSERT INTO "CrmSuppression" ("id", "tenantId", "channel", "contactHash", "addressHint", "kind", "source", "suppressionCode")
                         VALUES ($1, $2, 'EMAIL', 'hash', 'a…@example.test', 'SUPPRESSED', 'DELIVERY_EVENT', 'REQUESTED')`,
                        `sup-${SUITE}`,
                        T1,
                    ),
                ),
            ),
        ).toMatch(/CrmSuppression_delivery_event_stop/);
        expect(
            await dbRefusal(() =>
                asAppUser(T1, (tx) =>
                    tx.$executeRawUnsafe(
                        `INSERT INTO "CrmConsentEvent" ("id", "tenantId", "channel", "contactHash", "purposeKey", "kind", "source", "withdrawalCode")
                         VALUES ($1, $2, 'EMAIL', 'hash', '*', 'WITHDRAWN', 'DELIVERY_EVENT', 'UNSUBSCRIBED')`,
                        `con-${SUITE}`,
                        T1,
                    ),
                ),
            ),
        ).toMatch(/CrmConsentEvent_delivery_event_withdrawal/);

        // The sink stamps when it reported an event with its own clock, whatever the insert says.
        const stamped = await asAppUser(T1, async (tx) =>
            tx.$queryRawUnsafe<Array<{ emittedAt: Date }>>(
                `INSERT INTO "CrmMarketingSinkEvent" ("id", "tenantId", "sinkMessageId", "kind", "occurredAt", "emittedAt")
                 VALUES ($1, $2, $3, 'DELIVERED', now(), '2001-01-01') RETURNING "emittedAt"`,
                `sev-${SUITE}`,
                T1,
                event.sinkMessageId,
            ),
        );
        expect(stamped[0].emittedAt.getTime()).toBeGreaterThan(Date.now() - 3_600_000);
    });
});
