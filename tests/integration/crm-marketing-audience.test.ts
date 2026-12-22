/**
 * P09.1a — CRM: THE MARKETING AUDIENCE (Inflect Business), against the real
 * database with row-level security live.
 *
 * The rules this part carries: a list is kept for one purpose on e-mail, and
 * its audience is decided again on every read from the latest consent fact
 * and the latest suppression of each address; unknown eligibility is
 * excluded, never assumed; a suppression overrides any grant, before or
 * after it, until a sales manager lifts it; a reviewer is given counts,
 * reasons and masked hints, never a restricted person or a full address;
 * ten consented addresses with two suppressed and one later withdrawn leave
 * exactly seven; a segment only narrows; only a person holding
 * `crm.campaigns_manage` prepares; the database refuses a changed purpose, a
 * campaign on another purpose's list, a rewritten suppression and a delete;
 * and another workspace, or one without CRM, sees and changes nothing.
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
import { createCrmPerson, updateCrmPerson } from '@/app-layer/usecases/crm/people';
import { createCrmAccount, linkCrmPersonToAccount } from '@/app-layer/usecases/crm/accounts';
import {
    addConsentedCrmListSubscriptions,
    addCrmListSubscriptions,
    createCrmMarketingList,
    getCrmMarketingList,
    listCrmListSubscriptions,
    listCrmMarketingLists,
    removeCrmListSubscription,
    updateCrmMarketingList,
} from '@/app-layer/usecases/crm/marketing-lists';
import { createCrmSegment, getCrmSegment, listCrmSegments, updateCrmSegment } from '@/app-layer/usecases/crm/marketing-segments';
import {
    checkCrmSuppression,
    liftCrmSuppression,
    listCrmSuppressions,
    recordCrmSuppression,
} from '@/app-layer/usecases/crm/marketing-suppressions';
import { createCrmCampaign, getCrmCampaign, listCrmCampaigns, updateCrmCampaign } from '@/app-layer/usecases/crm/marketing-campaigns';
import { readCrmCampaignAudience, readCrmListAudience, type CrmAudienceSummary } from '@/app-layer/usecases/crm/marketing-audience';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

/** Digits only, so no fixture name can spell a word another suite matches on. */
const SUITE = randomUUID().replace(/[^0-9]/g, '').slice(0, 8).padEnd(8, '0');
const ORG_A = `cqmk-a-${SUITE}`;
const ORG_B = `cqmk-b-${SUITE}`;
const ORG_C = `cqmk-c-${SUITE}`;
/** CRM alone (EXPLICIT policy, CRM granted). */
const T1 = `cqmk-t1-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T2 = `cqmk-t2-${SUITE}`;
/** Another organization's workspace holding CRM. */
const T3 = `cqmk-t3-${SUITE}`;
const TENANTS = [T1, T2, T3];

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'owner' | 'manager' | 'seller' | 'reader' | 'owner2' | 'owner3', string> = {
    owner: '',
    manager: '',
    seller: '',
    reader: '',
    owner2: '',
    owner3: '',
};

async function ctxOf(tenantId: string, userId: string): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId }, userId);
    return makeRequestContext(t.role, {
        requestId: randomUUID(),
        userId,
        tenantId: t.tenant.id,
        tenantSlug: t.tenant.slug,
        role: t.role,
        membershipRole: t.membership.role,
        permissions: t.permissions,
        appPermissions: t.appPermissions,
        heldModules: t.heldModules,
    });
}

const marketer = () => ctxOf(T1, user.manager);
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
const NEWSLETTER_WORDS = 'Send me the monthly newsletter by e-mail.';

/** A fresh purpose code, so each test's consent facts are its own. */
const purpose = () => `news_${SUITE}_${++seq}`;

/** A published form whose one consent is for `purposeKey`, by the owner. */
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
            consents: [{ key: purposeKey, channel: 'EMAIL', label: NEWSLETTER_WORDS }],
            sourceCode: 'website-newsletter',
            assigneeUserIds: [user.seller],
        } as never,
    });
    return { publicId: published.form.publicId, purposeKey };
}

/** The person at `address` agrees to the form's purpose. */
async function grant(form: { publicId: string; purposeKey: string }, address: string): Promise<void> {
    expect(
        await submitCrmIntake(form.publicId, {
            submissionKey: `sub-${randomUUID()}`,
            formVersion: 1,
            fields: { personName: 'Абонат Тестов', email: address },
            consents: { [form.purposeKey]: true },
        }),
    ).toEqual({ status: 'RECEIVED' });
}

const address = (n: number) => `reader${n}-${SUITE}@list.example.test`;

async function person(n: number, options: { email?: string | null; visibility?: 'TEAM' | 'PRIVATE'; as?: 'seller' | 'manager' } = {}) {
    const ctx = await ctxOf(T1, user[options.as ?? 'seller']);
    return createCrmPerson(ctx, {
        fullName: `Читател ${n}`,
        ...(options.email === null ? {} : { email: options.email ?? address(n) }),
        visibility: options.visibility ?? 'TEAM',
    });
}

async function list(purposeKey: string, label = `Бюлетин ${SUITE} ${++seq}`) {
    return createCrmMarketingList(await marketer(), { label, purposeKey, defaultLanguage: 'bg' });
}

function reasons(audience: CrmAudienceSummary): Record<string, number> {
    return Object.fromEntries(audience.excluded.filter((e) => e.count > 0).map((e) => [e.reason, e.count]));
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
        const email = `cqmk-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CQMK ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.manager, role: Role.ADMIN },
            { tenantId: T1, userId: user.seller, role: Role.EDITOR },
            { tenantId: T1, userId: user.reader, role: Role.READER },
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
    // A campaign's revisions, decisions, test sends and frozen recipients name it (P09.2).
    await prisma.crmMarketingSinkMessage.deleteMany(inTenants);
    await prisma.crmCampaignTestSend.deleteMany(inTenants);
    await prisma.crmCampaignRecipient.deleteMany(inTenants);
    await prisma.crmCampaignDecision.deleteMany(inTenants);
    await prisma.crmCampaignRevision.deleteMany(inTenants);
    await prisma.crmCampaign.deleteMany(inTenants);
    await prisma.crmSegment.deleteMany(inTenants);
    await prisma.crmListSubscription.deleteMany(inTenants);
    await prisma.crmMarketingList.deleteMany(inTenants);
    // A lift names the stop it lifted: the lifts first.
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

describe('the audience', () => {
    it('ten consented addresses, two suppressed and one later withdrawn, leave exactly seven, told in counts and reasons', async () => {
        const purposeKey = purpose();
        const form = await consentForm(purposeKey);
        const people = [];
        for (let n = 1; n <= 10; n += 1) {
            people.push(await person(n));
            await grant(form, address(n));
        }
        const l = await list(purposeKey);

        const first = await addConsentedCrmListSubscriptions(await marketer(), l.id);
        expect(first.added).toBe(10);
        // Asked again, nobody is added twice.
        const again = await addConsentedCrmListSubscriptions(await marketer(), l.id);
        expect(again.added).toBe(0);
        expect(again.skipped).toEqual(expect.arrayContaining([{ reason: 'EXISTING', count: 10 }]));

        // Every subscription keeps the basis it was made on: the form, its version and when.
        const subs = await listCrmListSubscriptions(await marketer(), l.id, { limit: 100 });
        expect(subs.items).toHaveLength(10);
        for (const s of subs.items) {
            expect(s.source).toBe('CONSENT');
            expect(s.basis?.policyVersion).toBe(`${form.publicId}@v1`);
        }

        const before = await readCrmListAudience(await marketer(), l.id);
        expect({ candidates: before.candidates, eligible: before.eligible }).toEqual({ candidates: 10, eligible: 10 });

        // Two addresses are suppressed (a repeat is the same stop), and a third withdraws.
        const stop1 = await recordCrmSuppression(await seller(), { address: address(1), code: 'REQUESTED' });
        expect(stop1.replayed).toBe(false);
        expect((await recordCrmSuppression(await marketer(), { address: address(1).toUpperCase(), code: 'COMPLAINT' })).replayed).toBe(true);
        await recordCrmSuppression(await marketer(), { address: address(2), code: 'INVALID_ADDRESS' });
        await recordCrmConsentWithdrawal(await seller(), { channel: 'EMAIL', value: address(3), purposeKey, code: 'UNSUBSCRIBED' });

        const audience = await readCrmListAudience(await marketer(), l.id);
        expect({ subscriptions: audience.subscriptions, candidates: audience.candidates, eligible: audience.eligible }).toEqual({
            subscriptions: 10,
            candidates: 10,
            eligible: 7,
        });
        expect(reasons(audience)).toEqual({ SUPPRESSED: 2, WITHDRAWN_FOR_PURPOSE: 1 });
        expect(audience.eligible + audience.excluded.reduce((n, e) => n + e.count, 0)).toBe(audience.candidates);
        expect(audience.eligibleByLanguage).toEqual({ bg: 7, en: 0 });

        // The page names the seven, each with a masked hint only.
        const shown = audience.page.rows.map((r) => r.personId);
        expect(shown).toHaveLength(7);
        expect(shown).not.toEqual(expect.arrayContaining([people[0].id]));
        expect(shown).not.toEqual(expect.arrayContaining([people[1].id]));
        expect(shown).not.toEqual(expect.arrayContaining([people[2].id]));
        for (const r of audience.page.rows) expect(r.addressHint).toBe(`r…@list.example.test`);
        const wire = JSON.stringify(audience);
        for (let n = 1; n <= 10; n += 1) expect(wire.includes(address(n))).toBe(false);

        // A form sent in later about a withdrawn or suppressed address brings nobody back.
        await grant(form, address(3));
        await grant(form, address(1));
        const regranted = await readCrmListAudience(await marketer(), l.id);
        expect({ eligible: regranted.eligible, excluded: regranted.excluded }).toEqual({ eligible: 7, excluded: audience.excluded });
        const second = await list(purposeKey);
        const third = people[2].id;
        const kept = await addCrmListSubscriptions(await marketer(), second.id, { personIds: [third] });
        expect(kept.rows).toEqual([expect.objectContaining({ outcome: 'ADDED', consent: 'WITHDRAWN_FOR_PURPOSE' })]);
        const consented = await list(purposeKey);
        await addConsentedCrmListSubscriptions(await marketer(), consented.id);
        expect(await prisma.crmListSubscription.count({ where: { tenantId: T1, listId: consented.id, personId: third } })).toBe(0);

        // A campaign of the list sees the same audience, decided again.
        const campaign = await createCrmCampaign(await marketer(), { label: `Декември ${SUITE}`, listId: l.id });
        expect(campaign).toMatchObject({ purposeKey, channel: 'EMAIL', status: 'DRAFT', segmentId: null });
        const viaCampaign = await readCrmCampaignAudience(await marketer(), campaign.id);
        expect({ eligible: viaCampaign.eligible, excluded: viaCampaign.excluded }).toEqual({ eligible: audience.eligible, excluded: audience.excluded });
    });

    it('excludes unknown eligibility, a shared address, a missing address and a person made private, and adds nobody it cannot see', async () => {
        const purposeKey = purpose();
        const form = await consentForm(purposeKey);
        const l = await list(purposeKey);
        const unknown = await person(101);
        const sharedA = await person(102, { email: `shared-${SUITE}@list.example.test` });
        const sharedB = await person(103, { email: `shared-${SUITE}@list.example.test` });
        await grant(form, `shared-${SUITE}@list.example.test`);
        const noAddress = await person(104, { email: null });
        const laterPrivate = await person(105);
        await grant(form, address(105));
        const othersPrivate = await person(106, { visibility: 'PRIVATE' });
        const ownPrivate = await person(107, { visibility: 'PRIVATE', as: 'manager' });

        const added = await addCrmListSubscriptions(await marketer(), l.id, {
            personIds: [unknown.id, sharedA.id, sharedB.id, noAddress.id, laterPrivate.id, othersPrivate.id, ownPrivate.id, 'nobody'],
        });
        expect(Object.fromEntries(added.rows.map((r) => [r.personId, [r.outcome, r.reason ?? r.consent]]))).toEqual({
            [unknown.id]: ['ADDED', 'NO_CONSENT_RECORDED'],
            [sharedA.id]: ['ADDED', 'GRANTED'],
            [sharedB.id]: ['ADDED', 'GRANTED'],
            [noAddress.id]: ['EXCLUDED', 'NO_ADDRESS'],
            [laterPrivate.id]: ['ADDED', 'GRANTED'],
            // Another seller's private person is not found, never named.
            [othersPrivate.id]: ['EXCLUDED', 'NOT_FOUND'],
            [ownPrivate.id]: ['EXCLUDED', 'RESTRICTED'],
            nobody: ['EXCLUDED', 'NOT_FOUND'],
        });

        // The seller makes a listed person private: the audience counts them as restricted, and the list hides who.
        await updateCrmPerson(await seller(), laterPrivate.id, { version: laterPrivate.version, visibility: 'PRIVATE' });
        const audience = await readCrmListAudience(await marketer(), l.id);
        expect({ candidates: audience.candidates, eligible: audience.eligible }).toEqual({ candidates: 4, eligible: 1 });
        expect(reasons(audience)).toEqual({ NO_CONSENT_RECORDED: 1, DUPLICATE_ADDRESS: 1, RESTRICTED: 1 });
        expect(audience.page.rows.map((r) => r.personId)).toEqual([sharedA.id]);

        const subs = await listCrmListSubscriptions(await marketer(), l.id);
        const hidden = subs.items.filter((s) => s.restricted);
        expect(hidden).toHaveLength(1);
        expect(hidden[0]).toMatchObject({ personId: null, personName: null });
        expect(JSON.stringify(subs).includes(laterPrivate.id)).toBe(false);

        // A manual subscription of somebody with no consent records no basis.
        expect(subs.items.find((s) => s.personId === unknown.id)?.basis).toBeNull();

        // Removing is a stamp; removing twice is the same answer.
        const sub = subs.items.find((s) => s.personId === unknown.id)!;
        const removed = await removeCrmListSubscription(await marketer(), sub.id);
        expect(removed.status).toBe('REMOVED');
        expect((await removeCrmListSubscription(await marketer(), sub.id)).removedAt).toBe(removed.removedAt);
        expect(reasons(await readCrmListAudience(await marketer(), l.id))).toEqual({ DUPLICATE_ADDRESS: 1, RESTRICTED: 1 });
    });

    it('lets a suppression override a later grant until a sales manager lifts it', async () => {
        const purposeKey = purpose();
        const form = await consentForm(purposeKey);
        const l = await list(purposeKey);
        const p = await person(201);
        const stop = await recordCrmSuppression(await seller(), { address: address(201), code: 'REQUESTED' });
        await grant(form, address(201));
        await addCrmListSubscriptions(await marketer(), l.id, { personIds: [p.id] });
        expect(reasons(await readCrmListAudience(await marketer(), l.id))).toEqual({ SUPPRESSED: 1 });
        expect(await checkCrmSuppression(await seller(), { address: address(201) })).toMatchObject({ suppressed: true });

        // A seller records a stop but never lifts one.
        expect(await reasonOf(liftCrmSuppression(await seller(), stop.suppression.id, { code: 'ENTERED_IN_ERROR' }))).toEqual({
            status: 403,
            reason: 'CRM_TEAM_MANAGE_REQUIRED',
        });
        expect(await reasonOf(liftCrmSuppression(await marketer(), stop.suppression.id, { code: 'BECAUSE' }))).toEqual({
            status: 400,
            reason: 'CRM_SUPPRESSION_LIFT_CODE',
        });
        const lifted = await liftCrmSuppression(await marketer(), stop.suppression.id, { code: 'ENTERED_IN_ERROR' });
        expect(lifted).toMatchObject({ kind: 'LIFTED', liftsId: stop.suppression.id, current: true });
        expect((await readCrmListAudience(await marketer(), l.id)).eligible).toBe(1);

        // A lift is not a stop, and an old stop cannot be lifted twice.
        expect(await reasonOf(liftCrmSuppression(await marketer(), lifted.id, { code: 'OTHER' }))).toEqual({
            status: 400,
            reason: 'CRM_SUPPRESSION_NOT_A_STOP',
        });
        expect(await reasonOf(liftCrmSuppression(await marketer(), stop.suppression.id, { code: 'OTHER' }))).toEqual({
            status: 409,
            reason: 'CRM_SUPPRESSION_LIFT_STALE',
        });

        // A new stop overrides again; only the latest fact is current.
        const second = await recordCrmSuppression(await marketer(), { address: address(201), code: 'COMPLAINT' });
        expect(second.replayed).toBe(false);
        expect(reasons(await readCrmListAudience(await marketer(), l.id))).toEqual({ SUPPRESSED: 1 });
        const listed = await listCrmSuppressions(await marketer(), { limit: 100 });
        const mine = listed.items.filter((s) => [stop.suppression.id, lifted.id, second.suppression.id].includes(s.id));
        expect(Object.fromEntries(mine.map((s) => [s.id, s.current]))).toEqual({
            [stop.suppression.id]: false,
            [lifted.id]: false,
            [second.suppression.id]: true,
        });
        expect(JSON.stringify(listed).includes(address(201))).toBe(false);
        expect(second.suppression.addressHint).toBe('r…@list.example.test');

        // A seller may record and check, never read the register.
        expect(await reasonOf(listCrmSuppressions(await seller()))).toMatchObject({ status: 403 });
    });
});

describe('segments and campaigns', () => {
    it('a segment only narrows, and a campaign keeps its list, purpose and channel', async () => {
        const purposeKey = purpose();
        const form = await consentForm(purposeKey);
        const l = await list(purposeKey);
        const en1 = await person(301);
        const en2 = await person(302);
        const bg1 = await person(303);
        for (const n of [301, 302, 303]) await grant(form, address(n));
        const account = await createCrmAccount(await seller(), { name: `Клиент ООД ${SUITE}`, status: 'CUSTOMER' });
        await linkCrmPersonToAccount(await seller(), account.id, { personId: en1.id });
        await addCrmListSubscriptions(await marketer(), l.id, { personIds: [en1.id, en2.id], language: 'en' });
        await addCrmListSubscriptions(await marketer(), l.id, { personIds: [bg1.id] });

        const english = await createCrmSegment(await marketer(), l.id, { label: 'English', rules: { languages: ['en'] } });
        const customers = await createCrmSegment(await marketer(), l.id, { label: 'Customers', rules: { accountStatuses: ['CUSTOMER'] } });
        expect(await reasonOf(createCrmSegment(await marketer(), l.id, { label: 'Bad', rules: { country: 'BG' } }))).toEqual({
            status: 400,
            reason: 'CRM_SEGMENT_RULES_INVALID',
        });
        expect((await listCrmSegments(await marketer(), l.id)).items.map((s) => s.id).sort()).toEqual([english.id, customers.id].sort());

        const en = await readCrmListAudience(await marketer(), l.id, { segmentId: english.id });
        expect({ outside: en.outsideSegment, candidates: en.candidates, eligible: en.eligible, byLanguage: en.eligibleByLanguage }).toEqual({
            outside: 1,
            candidates: 2,
            eligible: 2,
            byLanguage: { bg: 0, en: 2 },
        });
        const cu = await readCrmListAudience(await marketer(), l.id, { segmentId: customers.id });
        expect(cu.page.rows.map((r) => r.personId)).toEqual([en1.id]);

        // A campaign narrows by a segment of its own list only.
        const other = await list(purposeKey);
        const foreign = await createCrmSegment(await marketer(), other.id, { label: 'Elsewhere', rules: {} });
        expect(await reasonOf(createCrmCampaign(await marketer(), { label: 'X', listId: l.id, segmentId: foreign.id }))).toEqual({
            status: 400,
            reason: 'CRM_CAMPAIGN_SEGMENT',
        });
        const campaign = await createCrmCampaign(await marketer(), { label: 'Customers only', listId: l.id, segmentId: customers.id });
        expect((await readCrmCampaignAudience(await marketer(), campaign.id)).eligible).toBe(1);

        // Changes name the version they read.
        expect(await reasonOf(updateCrmCampaign(await marketer(), campaign.id, { expectedVersion: 99, label: 'Late' }))).toMatchObject({
            status: 409,
            reason: 'CRM_STALE_VERSION',
        });
        const moved = await updateCrmCampaign(await marketer(), campaign.id, { expectedVersion: campaign.version, segmentId: null });
        expect(moved).toMatchObject({ segmentId: null, version: campaign.version + 1 });
        expect((await readCrmCampaignAudience(await marketer(), campaign.id)).eligible).toBe(3);

        // What a campaign uses stays: an archive is refused while it does.
        const withSegment = await updateCrmCampaign(await marketer(), campaign.id, { expectedVersion: moved.version, segmentId: english.id });
        expect(await reasonOf(updateCrmSegment(await marketer(), english.id, { expectedVersion: english.version, archive: true }))).toEqual({
            status: 409,
            reason: 'CRM_SEGMENT_IN_USE',
        });
        const listNow = await getCrmMarketingList(await marketer(), l.id);
        expect(await reasonOf(updateCrmMarketingList(await marketer(), l.id, { expectedVersion: listNow.version, archive: true }))).toEqual({
            status: 409,
            reason: 'CRM_MARKETING_LIST_IN_USE',
        });
        const archived = await updateCrmCampaign(await marketer(), campaign.id, { expectedVersion: withSegment.version, archive: true });
        expect(archived.status).toBe('ARCHIVED');
        expect(await reasonOf(updateCrmCampaign(await marketer(), campaign.id, { expectedVersion: archived.version, label: 'Again' }))).toEqual({
            status: 409,
            reason: 'CRM_CAMPAIGN_ARCHIVED',
        });
        expect((await listCrmCampaigns(await marketer(), { listId: l.id })).items).toEqual([]);
        expect((await listCrmCampaigns(await marketer(), { listId: l.id, status: 'ARCHIVED' })).items.map((c) => c.id)).toEqual([campaign.id]);
        const closed = await updateCrmMarketingList(await marketer(), l.id, { expectedVersion: listNow.version, archive: true });
        expect(closed.status).toBe('ARCHIVED');
        expect(await reasonOf(addCrmListSubscriptions(await marketer(), l.id, { personIds: [en2.id] }))).toEqual({
            status: 409,
            reason: 'CRM_MARKETING_LIST_ARCHIVED',
        });
    });
});

describe('who may prepare', () => {
    it('is a person holding crm.campaigns_manage, in a workspace holding CRM, inside it', async () => {
        const purposeKey = purpose();
        const l = await list(purposeKey);
        const asSeller = await seller();
        expect(await reasonOf(createCrmMarketingList(asSeller, { label: 'Mine', purposeKey, defaultLanguage: 'bg' }))).toEqual({
            status: 403,
            reason: 'CRM_CAMPAIGNS_MANAGE_REQUIRED',
        });
        expect(await reasonOf(readCrmListAudience(asSeller, l.id))).toMatchObject({ status: 403 });
        expect(await reasonOf(readCrmListAudience(await ctxOf(T1, user.reader), l.id))).toMatchObject({ status: 403 });
        const asKey = { ...(await marketer()), apiKeyId: `key-${SUITE}` };
        expect(await reasonOf(listCrmMarketingLists(asKey))).toEqual({ status: 403, reason: 'CRM_MARKETING_NEEDS_A_PERSON' });

        // The OWNER holds the key; another workspace's owner finds nothing.
        expect((await getCrmMarketingList(await ctxOf(T1, user.owner), l.id)).id).toBe(l.id);
        expect(await reasonOf(getCrmMarketingList(await ctxOf(T3, user.owner3), l.id))).toEqual({
            status: 404,
            reason: 'CRM_MARKETING_LIST_NOT_FOUND',
        });
        expect((await listCrmMarketingLists(await ctxOf(T3, user.owner3))).items).toEqual([]);
        expect(await reasonOf(listCrmMarketingLists(await ctxOf(T2, user.owner2)))).toMatchObject({ status: 404 });
        expect(await reasonOf(recordCrmSuppression(await ctxOf(T2, user.owner2), { address: address(1), code: 'REQUESTED' }))).toMatchObject({
            status: 404,
        });

        // A list's purpose is a code, never "every purpose", and its channel e-mail.
        expect(await reasonOf(createCrmMarketingList(await marketer(), { label: 'All', purposeKey: '*', defaultLanguage: 'bg' }))).toMatchObject({
            status: 400,
            reason: 'CRM_PURPOSE_KEY',
        });
        expect(
            await reasonOf(createCrmMarketingList(await marketer(), { label: 'Calls', purposeKey, channel: 'PHONE', defaultLanguage: 'bg' })),
        ).toMatchObject({ status: 400, reason: 'CRM_CAMPAIGN_CHANNEL' });
    });
});

describe('another workspace holding CRM', () => {
    it('reads, changes, lifts and counts none of A’s lists, members, segments, suppressions or campaigns', async () => {
        const purposeKey = purpose();
        const form = await consentForm(purposeKey);
        const p = await person(501);
        await grant(form, address(501));
        const l = await list(purposeKey);
        const added = await addCrmListSubscriptions(await marketer(), l.id, { personIds: [p.id] });
        const subId = added.rows[0].subscriptionId as string;
        const segment = await createCrmSegment(await marketer(), l.id, { label: 'Bulgarian', rules: { languages: ['bg'] } });
        const campaign = await createCrmCampaign(await marketer(), { label: `Other ${SUITE}`, listId: l.id });
        const stop = await recordCrmSuppression(await marketer(), { address: address(502), code: 'REQUESTED' });

        const other = await ctxOf(T3, user.owner3);
        expect(await reasonOf(readCrmListAudience(other, l.id))).toEqual({ status: 404, reason: 'CRM_MARKETING_LIST_NOT_FOUND' });
        expect(await reasonOf(listCrmListSubscriptions(other, l.id))).toEqual({ status: 404, reason: 'CRM_MARKETING_LIST_NOT_FOUND' });
        expect(await reasonOf(removeCrmListSubscription(other, subId))).toEqual({ status: 404, reason: 'CRM_LIST_SUBSCRIPTION_NOT_FOUND' });
        expect(await reasonOf(getCrmSegment(other, segment.id))).toEqual({ status: 404, reason: 'CRM_SEGMENT_NOT_FOUND' });
        expect(await reasonOf(updateCrmSegment(other, segment.id, { expectedVersion: segment.version, archive: true }))).toEqual({
            status: 404,
            reason: 'CRM_SEGMENT_NOT_FOUND',
        });
        expect(await reasonOf(getCrmCampaign(other, campaign.id))).toEqual({ status: 404, reason: 'CRM_CAMPAIGN_NOT_FOUND' });
        expect(await reasonOf(readCrmCampaignAudience(other, campaign.id))).toEqual({ status: 404, reason: 'CRM_CAMPAIGN_NOT_FOUND' });
        expect(await reasonOf(createCrmCampaign(other, { label: 'Borrowed', listId: l.id }))).toMatchObject({
            status: 400,
            reason: 'CRM_MARKETING_LIST_NOT_FOUND',
        });
        expect((await listCrmCampaigns(other)).items).toEqual([]);

        // A's suppression is A's: another workspace neither sees nor lifts it, and its own check says nothing.
        expect(await reasonOf(liftCrmSuppression(other, stop.suppression.id, { code: 'ENTERED_IN_ERROR' }))).toEqual({
            status: 404,
            reason: 'CRM_SUPPRESSION_NOT_FOUND',
        });
        expect((await listCrmSuppressions(other)).items).toEqual([]);
        expect(await checkCrmSuppression(other, { address: address(502) })).toEqual({ suppressed: false, latest: null });

        // Its own list cannot take A's person.
        const theirs = await createCrmMarketingList(other, { label: 'Theirs', purposeKey, defaultLanguage: 'bg' });
        const borrowed = await addCrmListSubscriptions(other, theirs.id, { personIds: [p.id] });
        expect(borrowed.rows).toEqual([expect.objectContaining({ personId: p.id, outcome: 'EXCLUDED', reason: 'NOT_FOUND' })]);
        expect((await readCrmListAudience(other, theirs.id)).candidates).toBe(0);

        // Under its own context the database shows none of A's rows in any of the five tables.
        for (const table of ['CrmMarketingList', 'CrmListSubscription', 'CrmSegment', 'CrmSuppression', 'CrmCampaign']) {
            const seen = await asAppUser(T3, (tx) =>
                tx.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*)::bigint AS n FROM "${table}" WHERE "tenantId" = $1`, T1),
            );
            expect({ table, n: Number(seen[0].n) }).toEqual({ table, n: 0 });
        }
    });
});

describe('the database', () => {
    it('refuses a changed purpose, a campaign of another purpose, a rewritten suppression, a revived subscription and a delete', async () => {
        const purposeKey = purpose();
        const l = await list(purposeKey);
        const p = await person(401);
        const added = await addCrmListSubscriptions(await marketer(), l.id, { personIds: [p.id] });
        const subId = added.rows[0].subscriptionId as string;
        await removeCrmListSubscription(await marketer(), subId);
        const stop = await recordCrmSuppression(await marketer(), { address: address(401), code: 'REQUESTED' });
        const campaign = await getCrmCampaign(await marketer(), (await createCrmCampaign(await marketer(), { label: 'DB', listId: l.id })).id);
        const other = await list(purposeKey);

        expect(
            await dbRefusal(() =>
                asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmMarketingList" SET "purposeKey" = 'other' WHERE "id" = $1`, l.id)),
            ),
        ).toContain('CRM_MARKETING_LIST_FROZEN');
        expect(
            await dbRefusal(() =>
                asAppUser(T1, (tx) =>
                    tx.$executeRawUnsafe(
                        `INSERT INTO "CrmCampaign" ("id","tenantId","campaignLabel","listId","purposeKey","channel","status","version","createdByUserId","updatedAt")
                         VALUES ($1, $2, 'Wrong', $3, 'other_purpose', 'EMAIL', 'DRAFT', 1, $4, now())`,
                        `cmp-${SUITE}`,
                        T1,
                        l.id,
                        user.manager,
                    ),
                ),
            ),
        ).toContain('CRM_CAMPAIGN_LIST');
        expect(
            await dbRefusal(() =>
                asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmCampaign" SET "listId" = $1 WHERE "id" = $2`, other.id, campaign.id)),
            ),
        ).toContain('CRM_CAMPAIGN_FROZEN');
        expect(
            await dbRefusal(() =>
                asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmSuppression" SET "suppressionCode" = 'OTHER' WHERE "id" = $1`, stop.suppression.id)),
            ),
        ).toContain('CRM_SUPPRESSION_FROZEN');
        expect(
            await dbRefusal(() =>
                asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmListSubscription" SET "status" = 'ACTIVE', "removedAt" = NULL WHERE "id" = $1`, subId)),
            ),
        ).toContain('CRM_LIST_SUBSCRIPTION_FROZEN');
        expect(
            await dbRefusal(() => asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmSuppression" WHERE "id" = $1`, stop.suppression.id))),
        ).toContain('permission denied');
        expect(
            await dbRefusal(() => asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmListSubscription" WHERE "id" = $1`, subId))),
        ).toContain('permission denied');

        // Another workspace's rows are invisible to its context.
        const seen = await asAppUser(T3, (tx) =>
            tx.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*)::bigint AS n FROM "CrmMarketingList" WHERE "tenantId" = $1`, T1),
        );
        expect(Number(seen[0].n)).toBe(0);
    });
});
