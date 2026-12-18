/**
 * P09.2a — CRM: PREPARING A CAMPAIGN (Inflect Business), against the real
 * database with row-level security live.
 *
 * The rules this part carries: a campaign's message is versioned, in both
 * languages, from a closed set of merge fields with an unsubscribe link in
 * each body; its audience is frozen once, every candidate kept with the
 * decision made at the freeze, so ten consented addresses with two
 * suppressed and one withdrawn freeze to exactly seven eligible of ten, and a
 * later change to the list or to a suppression never moves the frozen rows; a
 * campaign is submitted only after a test of its current message in each
 * language, handed to the simulated sink and nowhere else; it is approved
 * only by a person holding `crm.campaigns_approve` who neither wrote the
 * message, froze the audience nor submitted it; a new message withdraws an
 * approval; every step names the version read and one command id, replayed
 * for the same input and refused for another; the database refuses the same
 * self-approval, a status moved without a decision, a recipient written
 * after the freeze and any rewrite; and another workspace, or one without
 * CRM, reads and changes nothing.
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
import { createCrmCampaign, getCrmCampaign, listCrmCampaigns, updateCrmCampaign } from '@/app-layer/usecases/crm/marketing-campaigns';
import { previewCrmCampaign, reviseCrmCampaign, sendCrmCampaignTest } from '@/app-layer/usecases/crm/campaign-revisions';
import { submitToMarketingSinkInTx } from '@/app-layer/usecases/crm/marketing-sink';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import {
    decideCrmCampaign,
    freezeCrmCampaignAudience,
    getCrmCampaignDetail,
    listCrmCampaignRecipients,
} from '@/app-layer/usecases/crm/campaign-decisions';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

/** Digits only, so no fixture name can spell a word another suite matches on. */
const SUITE = randomUUID().replace(/[^0-9]/g, '').slice(0, 8).padEnd(8, '0');
const ORG_A = `cqcp-a-${SUITE}`;
const ORG_B = `cqcp-b-${SUITE}`;
const ORG_C = `cqcp-c-${SUITE}`;
/** CRM alone (EXPLICIT policy, CRM granted). */
const T1 = `cqcp-t1-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T2 = `cqcp-t2-${SUITE}`;
/** Another organization's workspace holding CRM. */
const T3 = `cqcp-t3-${SUITE}`;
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

/** The ADMIN prepares: they hold `crm.campaigns_manage` (and the approval key, which never lets them approve their own work). */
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
const address = (n: number) => `buyer${n}-${SUITE}@campaign.example.test`;

const MESSAGE = {
    subjectBg: 'Новини за {{first_name|приятели}}',
    subjectEn: 'News for {{first_name|friends}}',
    bodyBg: 'Здравейте, {{full_name|приятели}}.\n\nОтписване: {{unsubscribe_link}}',
    bodyEn: 'Hello, {{full_name|friends}}.\n\nUnsubscribe: {{unsubscribe_link}}',
};

/** A published form whose one consent is for `purposeKey`, by the owner. */
async function consentForm(purposeKey: string): Promise<{ id: string; publicId: string; purposeKey: string }> {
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
    return { id: form.id, publicId: published.form.publicId, purposeKey };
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

async function person(n: number) {
    return createCrmPerson(await seller(), { fullName: `Купувач ${n}`, email: address(n), visibility: 'TEAM' });
}

/** A list of `count` consented people, numbered from `first`, with its form. */
async function consentedList(first: number, count: number) {
    const purposeKey = purpose();
    const form = await consentForm(purposeKey);
    const people = [];
    for (let n = first; n < first + count; n += 1) {
        people.push(await person(n));
        await grant(form, address(n));
    }
    const list = await createCrmMarketingList(await marketer(), { label: `Оферти ${SUITE} ${++seq}`, purposeKey, defaultLanguage: 'bg' });
    expect((await addConsentedCrmListSubscriptions(await marketer(), list.id)).added).toBe(count);
    return { purposeKey, form, people, list };
}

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
        const email = `cqcp-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CQCP ${k}` } })).id;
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

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.crmMarketingSinkMessage.deleteMany(inTenants);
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

describe('preparing a campaign', () => {
    it('freezes ten to seven, tests both languages in the sink, and is approved only by somebody else', async () => {
        const { purposeKey, form, people, list } = await consentedList(1, 10);
        await recordCrmSuppression(await seller(), { address: address(1), code: 'REQUESTED' });
        await recordCrmSuppression(await marketer(), { address: address(2), code: 'INVALID_ADDRESS' });
        await recordCrmConsentWithdrawal(await seller(), { channel: 'EMAIL', value: address(3), purposeKey, code: 'UNSUBSCRIBED' });

        const created = await createCrmCampaign(await marketer(), { label: `Декември ${SUITE}`, listId: list.id });
        expect(created).toMatchObject({ status: 'DRAFT', currentRevisionId: null, frozenAt: null });

        // The message: refused with a reason per problem, then written; the same command again is the same revision.
        const bad = await reasonOf(
            reviseCrmCampaign(await marketer(), created.id, { ...MESSAGE, bodyEn: 'No way out.', expectedVersion: created.version, commandId: cmd('rev') }),
        );
        expect(bad).toEqual({ status: 400, reason: 'CRM_CAMPAIGN_TEMPLATE_INVALID' });
        const revId = cmd('rev');
        const revised = await reviseCrmCampaign(await marketer(), created.id, { ...MESSAGE, expectedVersion: created.version, commandId: revId });
        expect(revised).toMatchObject({ replayed: false, unchanged: false, revision: { revisionNumber: 1, authorUserId: user.manager } });
        expect(revised.campaign.currentRevisionId).toBe(revised.revision.id);
        const again = await reviseCrmCampaign(await marketer(), created.id, { ...MESSAGE, expectedVersion: created.version, commandId: revId });
        expect(again).toMatchObject({ replayed: true, revision: { id: revised.revision.id } });
        expect(
            await reasonOf(
                reviseCrmCampaign(await marketer(), created.id, { ...MESSAGE, subjectEn: 'Other', expectedVersion: created.version, commandId: revId }),
            ),
        ).toEqual({ status: 409, reason: 'CRM_CAMPAIGN_COMMAND_REUSED' });
        const same = await reviseCrmCampaign(await marketer(), created.id, { ...MESSAGE, expectedVersion: revised.campaign.version, commandId: cmd('rev') });
        expect(same).toMatchObject({ unchanged: true, revision: { id: revised.revision.id } });

        const preview = await previewCrmCampaign(await approver(), created.id, { language: 'en' });
        expect(preview.message).toEqual({ subject: 'News for Maria', body: 'Hello, Maria Ivanova.\n\nUnsubscribe: https://unsubscribe.invalid/preview' });

        // Nothing is submitted before the audience is frozen; a stale freeze is refused.
        expect(
            await reasonOf(decideCrmCampaign(await marketer(), created.id, { kind: 'SUBMIT', expectedVersion: revised.campaign.version, commandId: cmd('sub') })),
        ).toEqual({ status: 409, reason: 'CRM_CAMPAIGN_STEP_NOT_ALLOWED' });
        expect(
            await reasonOf(freezeCrmCampaignAudience(await marketer(), created.id, { expectedVersion: created.version, commandId: cmd('frz') })),
        ).toMatchObject({ status: 409, reason: 'CRM_STALE_VERSION' });

        const frozen = await freezeCrmCampaignAudience(await marketer(), created.id, { expectedVersion: revised.campaign.version, commandId: cmd('frz') });
        expect(frozen.campaign).toMatchObject({ status: 'READY', recipientCount: 10, eligibleCount: 7, outsideSegmentCount: 0 });
        expect(frozen.decision).toMatchObject({ kind: 'FREEZE', fromStatus: 'DRAFT', toStatus: 'READY', decidedByUserId: user.manager });
        expect(
            await reasonOf(freezeCrmCampaignAudience(await marketer(), created.id, { expectedVersion: frozen.campaign.version, commandId: cmd('frz') })),
        ).toEqual({ status: 409, reason: 'CRM_CAMPAIGN_STEP_NOT_ALLOWED' });

        let detail = await getCrmCampaignDetail(await marketer(), created.id);
        expect(detail.audience).toMatchObject({ recipientCount: 10, eligibleCount: 7, eligibleByLanguage: { bg: 7, en: 0 } });
        expect(Object.fromEntries(detail.audience!.excluded.filter((e) => e.count > 0).map((e) => [e.reason, e.count]))).toEqual({
            SUPPRESSED: 2,
            WITHDRAWN_FOR_PURPOSE: 1,
        });
        expect(detail.submitBlocker).toBe('TEST_SEND_REQUIRED');
        expect(detail.can).toMatchObject({ freeze: false, editSegment: false, submit: false, testSend: true });
        const frozenHash = detail.audience!.audienceHash;

        const recipients = await listCrmCampaignRecipients(await approver(), created.id);
        expect(recipients.rows.map((r) => r.personId).sort()).toEqual(people.slice(3).map((p) => p.id).sort());
        expect(recipients.rows.map((r) => r.position)).toEqual([...recipients.rows.map((r) => r.position)].sort((a, b) => a - b));
        const wire = JSON.stringify({ recipients, detail });
        for (let n = 1; n <= 10; n += 1) expect(wire.includes(address(n))).toBe(false);

        // A later stop, a later consent and a later subscriber move nothing frozen: dispatch decides again (P09.2a2).
        await recordCrmSuppression(await seller(), { address: address(4), code: 'REQUESTED' });
        await person(11);
        await grant(form, address(11));
        expect((await addConsentedCrmListSubscriptions(await marketer(), list.id)).added).toBe(1);
        detail = await getCrmCampaignDetail(await marketer(), created.id);
        expect(detail.audience).toMatchObject({ recipientCount: 10, eligibleCount: 7, audienceHash: frozenHash });
        expect(await prisma.crmCampaignRecipient.count({ where: { tenantId: T1, campaignId: created.id, decision: 'ELIGIBLE' } })).toBe(7);

        // Submitting needs a test of the current message in each language; the sink takes each once.
        expect(
            await reasonOf(decideCrmCampaign(await marketer(), created.id, { kind: 'SUBMIT', expectedVersion: frozen.campaign.version, commandId: cmd('sub') })),
        ).toEqual({ status: 409, reason: 'CRM_CAMPAIGN_TEST_SEND_REQUIRED' });
        const testId = cmd('tst');
        const testBg = await sendCrmCampaignTest(await marketer(), created.id, { language: 'bg', commandId: testId, revisionId: revised.revision.id });
        expect(testBg).toMatchObject({ replayed: false, testSend: { language: 'bg', requestedByUserId: user.manager } });
        expect(testBg.message.subject).toBe('Новини за Мария');
        expect((await sendCrmCampaignTest(await marketer(), created.id, { language: 'bg', commandId: testId, revisionId: revised.revision.id })).replayed).toBe(true);
        expect(
            await reasonOf(sendCrmCampaignTest(await marketer(), created.id, { language: 'en', commandId: testId, revisionId: revised.revision.id })),
        ).toEqual({ status: 409, reason: 'CRM_CAMPAIGN_COMMAND_REUSED' });
        await sendCrmCampaignTest(await marketer(), created.id, { language: 'en', commandId: cmd('tst') });
        const sunk = await prisma.crmMarketingSinkMessage.findMany({ where: { tenantId: T1, campaignId: created.id }, orderBy: { acceptedAt: 'asc' } });
        expect(sunk.map((m) => [m.language, m.testUserId, m.contactHash, m.purposeKey])).toEqual([
            ['bg', user.manager, null, purposeKey],
            ['en', user.manager, null, purposeKey],
        ]);
        // The sink takes a delivery key once: handing it the bg message again keeps nothing new.
        const sinkAgain = await runInTenantContext(await marketer(), (db) =>
            submitToMarketingSinkInTx(db, T1, {
                deliveryKey: sunk[0].deliveryKey,
                campaignId: created.id,
                revisionId: sunk[0].revisionId,
                purposeKey,
                language: 'bg',
                contactHash: null,
                testUserId: user.manager,
                renderedHash: sunk[0].renderedHash,
            }),
        );
        expect(sinkAgain).toMatchObject({ sinkMessageId: sunk[0].id, accepted: false });
        expect(await prisma.crmMarketingSinkMessage.count({ where: { tenantId: T1, campaignId: created.id } })).toBe(2);

        const submitted = await decideCrmCampaign(await marketer(), created.id, {
            kind: 'SUBMIT',
            expectedVersion: (await getCrmCampaign(await marketer(), created.id)).version,
            commandId: cmd('sub'),
        });
        expect(submitted.campaign.status).toBe('PENDING_APPROVAL');

        // Whoever wrote, froze or submitted it never approves it, holding the key or not; nor does a seller.
        expect(
            await reasonOf(decideCrmCampaign(await marketer(), created.id, { kind: 'APPROVE', expectedVersion: submitted.campaign.version, commandId: cmd('apr') })),
        ).toEqual({ status: 403, reason: 'CRM_CAMPAIGN_SELF_APPROVAL' });
        expect(
            await reasonOf(decideCrmCampaign(await seller(), created.id, { kind: 'APPROVE', expectedVersion: submitted.campaign.version, commandId: cmd('apr') })),
        ).toEqual({ status: 403, reason: 'CRM_CAMPAIGNS_APPROVE_REQUIRED' });
        expect((await getCrmCampaignDetail(await approver(), created.id)).can).toMatchObject({ approve: true, return: true, revise: false, submit: false });
        expect((await getCrmCampaignDetail(await marketer(), created.id)).can).toMatchObject({ approve: false, withdraw: true });

        const approved = await decideCrmCampaign(await approver(), created.id, {
            kind: 'APPROVE',
            expectedVersion: submitted.campaign.version,
            commandId: cmd('apr'),
        });
        expect(approved.campaign).toMatchObject({ status: 'APPROVED', approvedRevisionId: revised.revision.id });
        expect(approved.decision).toMatchObject({ kind: 'APPROVE', decidedByUserId: user.owner, revisionId: revised.revision.id, audienceHash: frozenHash });

        // A new message withdraws the approval: the campaign is READY again and needs a fresh test and approval.
        const changed = await reviseCrmCampaign(await marketer(), created.id, {
            ...MESSAGE,
            subjectEn: 'Fresh news for {{first_name|friends}}',
            expectedVersion: approved.campaign.version,
            commandId: cmd('rev'),
        });
        expect(changed.campaign).toMatchObject({ status: 'READY', approvedRevisionId: null, currentRevisionId: changed.revision.id });
        expect(changed.revision.revisionNumber).toBe(2);
        detail = await getCrmCampaignDetail(await marketer(), created.id);
        expect(detail.decisions[0]).toMatchObject({ kind: 'REVISE', fromStatus: 'APPROVED', toStatus: 'READY', revisionId: changed.revision.id });
        expect(detail.submitBlocker).toBe('TEST_SEND_REQUIRED');
        expect(detail.testSends).toEqual([]);
        expect(detail.revisions.map((r) => r.revisionNumber)).toEqual([2, 1]);

        // Cancelling and archiving are recorded steps too, each with its reason.
        expect(
            await reasonOf(decideCrmCampaign(await marketer(), created.id, { kind: 'CANCEL', expectedVersion: changed.campaign.version, commandId: cmd('cnl'), code: 'OTHER' })),
        ).toEqual({ status: 409, reason: 'CRM_CAMPAIGN_STEP_NOT_ALLOWED' });
        const archived = await decideCrmCampaign(await marketer(), created.id, {
            kind: 'ARCHIVE',
            expectedVersion: changed.campaign.version,
            commandId: cmd('arc'),
        });
        expect(archived.campaign.status).toBe('ARCHIVED');
        expect(
            await reasonOf(sendCrmCampaignTest(await marketer(), created.id, { language: 'bg', commandId: cmd('tst') })),
        ).toEqual({ status: 409, reason: 'CRM_CAMPAIGN_ARCHIVED' });
        expect((await listCrmCampaigns(await approver(), { status: 'ARCHIVED' })).items.map((c) => c.id)).toContain(created.id);
    });

    it('returns a submission with a reason, lets the approver cancel an approved one, and refuses a frozen list of nobody', async () => {
        const { list } = await consentedList(21, 2);
        const c = await createCrmCampaign(await marketer(), { label: `Пролет ${SUITE}`, listId: list.id });
        const r = await reviseCrmCampaign(await marketer(), c.id, { ...MESSAGE, expectedVersion: c.version, commandId: cmd('rev') });
        const f = await freezeCrmCampaignAudience(await marketer(), c.id, { expectedVersion: r.campaign.version, commandId: cmd('frz') });
        await sendCrmCampaignTest(await marketer(), c.id, { language: 'bg', commandId: cmd('tst') });
        await sendCrmCampaignTest(await marketer(), c.id, { language: 'en', commandId: cmd('tst') });
        const s1 = await decideCrmCampaign(await marketer(), c.id, { kind: 'SUBMIT', expectedVersion: f.campaign.version, commandId: cmd('sub') });
        expect(
            await reasonOf(decideCrmCampaign(await approver(), c.id, { kind: 'RETURN', expectedVersion: s1.campaign.version, commandId: cmd('ret') })),
        ).toEqual({ status: 400, reason: 'CRM_CAMPAIGN_CODE' });
        const returned = await decideCrmCampaign(await approver(), c.id, {
            kind: 'RETURN',
            expectedVersion: s1.campaign.version,
            commandId: cmd('ret'),
            code: 'CONTENT_CHANGES',
        });
        expect(returned).toMatchObject({ campaign: { status: 'READY' }, decision: { kind: 'RETURN', decisionCode: 'CONTENT_CHANGES' } });
        const s2 = await decideCrmCampaign(await marketer(), c.id, { kind: 'SUBMIT', expectedVersion: returned.campaign.version, commandId: cmd('sub') });
        const a = await decideCrmCampaign(await approver(), c.id, { kind: 'APPROVE', expectedVersion: s2.campaign.version, commandId: cmd('apr') });
        const cancelled = await decideCrmCampaign(await approver(), c.id, {
            kind: 'CANCEL',
            expectedVersion: a.campaign.version,
            commandId: cmd('cnl'),
            code: 'NO_LONGER_NEEDED',
        });
        expect(cancelled.campaign.status).toBe('CANCELLED');
        // A cancelled campaign's message is final.
        expect(
            await reasonOf(reviseCrmCampaign(await marketer(), c.id, { ...MESSAGE, subjectBg: 'Друго', expectedVersion: cancelled.campaign.version, commandId: cmd('rev') })),
        ).toEqual({ status: 409, reason: 'CRM_CAMPAIGN_CONTENT_LOCKED' });

        // Everybody suppressed: nothing is frozen, and the draft can still be changed.
        const empty = await consentedList(31, 1);
        await recordCrmSuppression(await marketer(), { address: address(31), code: 'REQUESTED' });
        const e = await createCrmCampaign(await marketer(), { label: `Празна ${SUITE}`, listId: empty.list.id });
        expect(
            await reasonOf(freezeCrmCampaignAudience(await marketer(), e.id, { expectedVersion: e.version, commandId: cmd('frz') })),
        ).toEqual({ status: 409, reason: 'CRM_CAMPAIGN_AUDIENCE_EMPTY' });
        expect(await prisma.crmCampaignRecipient.count({ where: { tenantId: T1, campaignId: e.id } })).toBe(0);
        expect((await getCrmCampaign(await marketer(), e.id)).status).toBe('DRAFT');
        const archived = await updateCrmCampaign(await marketer(), e.id, { expectedVersion: e.version, archive: true });
        expect(archived.status).toBe('ARCHIVED');
        expect(await prisma.crmCampaignDecision.count({ where: { tenantId: T1, campaignId: e.id, kind: 'ARCHIVE' } })).toBe(1);
    });
});

describe('who may prepare and approve', () => {
    it('is a person: a seller reads nothing, a key prepares and approves nothing', async () => {
        const { list } = await consentedList(41, 1);
        const c = await createCrmCampaign(await marketer(), { label: `Ключ ${SUITE}`, listId: list.id });
        expect(await reasonOf(getCrmCampaignDetail(await seller(), c.id))).toEqual({ status: 403, reason: 'CRM_CAMPAIGNS_MANAGE_REQUIRED' });
        expect(await reasonOf(listCrmCampaigns(await seller()))).toEqual({ status: 403, reason: 'CRM_CAMPAIGNS_MANAGE_REQUIRED' });
        const key = { ...(await marketer()), apiKeyId: 'key-1' } as RequestContext;
        expect((await reasonOf(reviseCrmCampaign(key, c.id, { ...MESSAGE, expectedVersion: c.version, commandId: cmd('rev') }))).status).toBe(403);
        expect(await reasonOf(previewCrmCampaign(key, c.id, { language: 'bg' }))).toEqual({ status: 403, reason: 'CRM_MARKETING_NEEDS_A_PERSON' });
        const keyApprover = { ...(await approver()), apiKeyId: 'key-2' } as RequestContext;
        expect(
            await reasonOf(decideCrmCampaign(keyApprover, c.id, { kind: 'APPROVE', expectedVersion: c.version, commandId: cmd('apr') })),
        ).toEqual({ status: 403, reason: 'CRM_CAMPAIGN_DECISION_NEEDS_A_PERSON' });
    });

    it('stays in the workspace: another workspace holding CRM finds nothing, one without CRM is refused', async () => {
        const { list } = await consentedList(51, 1);
        const c = await createCrmCampaign(await marketer(), { label: `Чужда ${SUITE}`, listId: list.id });
        const r = await reviseCrmCampaign(await marketer(), c.id, { ...MESSAGE, expectedVersion: c.version, commandId: cmd('rev') });
        const f = await freezeCrmCampaignAudience(await marketer(), c.id, { expectedVersion: r.campaign.version, commandId: cmd('frz') });
        await sendCrmCampaignTest(await marketer(), c.id, { language: 'bg', commandId: cmd('tst') });
        const other = await ctxOf(T3, user.owner3);
        expect((await reasonOf(getCrmCampaignDetail(other, c.id))).status).toBe(404);
        expect((await reasonOf(listCrmCampaignRecipients(other, c.id))).status).toBe(404);
        expect((await reasonOf(previewCrmCampaign(other, c.id, { language: 'bg' }))).status).toBe(404);
        expect((await reasonOf(sendCrmCampaignTest(other, c.id, { language: 'en', commandId: cmd('tst') }))).status).toBe(404);
        expect((await reasonOf(reviseCrmCampaign(other, c.id, { ...MESSAGE, expectedVersion: f.campaign.version, commandId: cmd('rev') }))).status).toBe(404);
        expect((await reasonOf(freezeCrmCampaignAudience(other, c.id, { expectedVersion: f.campaign.version, commandId: cmd('frz') }))).status).toBe(404);
        expect((await reasonOf(decideCrmCampaign(other, c.id, { kind: 'ARCHIVE', expectedVersion: f.campaign.version, commandId: cmd('arc') }))).status).toBe(404);
        expect((await listCrmCampaigns(other)).items).toEqual([]);
        // Row by row, the other workspace's database role sees none of it.
        const seen = await asAppUser(T3, async (tx) => ({
            revisions: await tx.crmCampaignRevision.count({ where: { campaignId: c.id } }),
            decisions: await tx.crmCampaignDecision.count({ where: { campaignId: c.id } }),
            testSends: await tx.crmCampaignTestSend.count({ where: { campaignId: c.id } }),
            recipients: await tx.crmCampaignRecipient.count({ where: { campaignId: c.id } }),
            sink: await tx.crmMarketingSinkMessage.count({ where: { campaignId: c.id } }),
        }));
        expect(seen).toEqual({ revisions: 0, decisions: 0, testSends: 0, recipients: 0, sink: 0 });
        const own = await asAppUser(T1, async (tx) => ({
            revisions: await tx.crmCampaignRevision.count({ where: { campaignId: c.id } }),
            recipients: await tx.crmCampaignRecipient.count({ where: { campaignId: c.id } }),
            sink: await tx.crmMarketingSinkMessage.count({ where: { campaignId: c.id } }),
        }));
        expect(own).toEqual({ revisions: 1, recipients: 1, sink: 1 });
        const off = await ctxOf(T2, user.owner2);
        expect((await reasonOf(getCrmCampaignDetail(off, c.id))).status).toBe(404);
        expect((await reasonOf(listCrmCampaigns(off))).status).toBe(404);
        expect((await getCrmCampaign(await marketer(), c.id)).status).toBe('READY');
    });
});

describe('the database', () => {
    it('refuses a self-approval, a status moved without a decision, a recipient after the freeze and any rewrite', async () => {
        const { list } = await consentedList(61, 2);
        const c = await createCrmCampaign(await marketer(), { label: `База ${SUITE}`, listId: list.id });
        const r = await reviseCrmCampaign(await marketer(), c.id, { ...MESSAGE, expectedVersion: c.version, commandId: cmd('rev') });
        const f = await freezeCrmCampaignAudience(await marketer(), c.id, { expectedVersion: r.campaign.version, commandId: cmd('frz') });
        await sendCrmCampaignTest(await marketer(), c.id, { language: 'bg', commandId: cmd('tst') });
        await sendCrmCampaignTest(await marketer(), c.id, { language: 'en', commandId: cmd('tst') });
        const s = await decideCrmCampaign(await marketer(), c.id, { kind: 'SUBMIT', expectedVersion: f.campaign.version, commandId: cmd('sub') });
        const row = await prisma.crmCampaign.findUniqueOrThrow({ where: { id: c.id } });
        const last = await prisma.crmCampaignDecision.findFirstOrThrow({ where: { campaignId: c.id }, orderBy: { decisionNumber: 'desc' } });

        // The marketer, approving their own submission by hand.
        expect(
            await dbRefusal(() =>
                asAppUser(T1, (tx) =>
                    tx.$executeRawUnsafe(
                        `INSERT INTO "CrmCampaignDecision" ("id","tenantId","campaignId","decisionNumber","kind","fromStatus","toStatus","revisionId","contentHash","audienceHash","decidedByUserId","commandId","commandFingerprint")
                         VALUES ($1,$2,$3,$4,'APPROVE','PENDING_APPROVAL','APPROVED',$5,$6,$7,$8,$9,'fp')`,
                        randomUUID(),
                        T1,
                        c.id,
                        last.decisionNumber + 1,
                        row.currentRevisionId,
                        r.revision.contentHash,
                        row.audienceHash,
                        user.manager,
                        cmd('raw'),
                    ),
                ),
            ),
        ).toContain('CRM_CAMPAIGN_SELF_APPROVAL');
        expect(
            await dbRefusal(() =>
                asAppUser(T1, (tx) =>
                    tx.$executeRawUnsafe(`UPDATE "CrmCampaign" SET "status" = 'APPROVED', "version" = "version" + 1 WHERE "id" = $1`, c.id),
                ),
            ),
        ).toMatch(/CRM_CAMPAIGN_(DECISION_REQUIRED|NOT_APPROVED|APPROVAL)/);
        const recipient = await prisma.crmCampaignRecipient.findFirstOrThrow({ where: { campaignId: c.id } });
        expect(
            await dbRefusal(() =>
                asAppUser(T1, (tx) =>
                    tx.$executeRawUnsafe(
                        `INSERT INTO "CrmCampaignRecipient" ("id","tenantId","campaignId","position","personId","subscriptionId","language","contactHash","decision")
                         VALUES ($1,$2,$3,99,$4,$5,'bg','h','ELIGIBLE')`,
                        randomUUID(),
                        T1,
                        c.id,
                        recipient.personId,
                        recipient.subscriptionId,
                    ),
                ),
            ),
        ).toContain('CRM_CAMPAIGN_AUDIENCE_FROZEN');
        // The application role holds no UPDATE on either table; the owning
        // role, which does, meets the trigger.
        expect(
            await dbRefusal(() =>
                asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmCampaignRecipient" SET "decision" = 'SUPPRESSED' WHERE "id" = $1`, recipient.id)),
            ),
        ).toMatch(/permission denied/);
        expect(
            await dbRefusal(() => prisma.$executeRawUnsafe(`UPDATE "CrmCampaignRecipient" SET "decision" = 'SUPPRESSED' WHERE "id" = $1`, recipient.id)),
        ).toContain('CRM_CAMPAIGN_RECIPIENT_WRITTEN_ONCE');
        expect(
            await dbRefusal(() =>
                asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmCampaignDecision" SET "decisionCode" = 'OTHER' WHERE "id" = $1`, last.id)),
            ),
        ).toMatch(/permission denied/);
        expect(
            await dbRefusal(() => prisma.$executeRawUnsafe(`UPDATE "CrmCampaignDecision" SET "decisionCode" = 'OTHER' WHERE "id" = $1`, last.id)),
        ).toContain('CRM_CAMPAIGN_DECISION_WRITTEN_ONCE');
        expect(
            await dbRefusal(() =>
                asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmCampaignRevision" SET "formPageUrl" = 'https://x.test' WHERE "id" = $1`, r.revision.id)),
            ),
        ).toContain('CRM_CAMPAIGN_REVISION_WRITTEN_ONCE');
        expect(
            await dbRefusal(() => asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmCampaignDecision" WHERE "id" = $1`, last.id))),
        ).toMatch(/permission denied/);
        expect(
            await dbRefusal(() => asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmMarketingSinkMessage" WHERE "campaignId" = $1`, c.id))),
        ).toMatch(/permission denied/);
        expect((await getCrmCampaign(await marketer(), c.id)).status).toBe(s.campaign.status);
    });
});
