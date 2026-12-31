/**
 * P03.1 — CRM ACCOUNTS, PEOPLE AND LEADS (Inflect Business), against the real
 * database with row-level security live.
 *
 * The release gate this part carries: REPEATED CONVERSION KEEPS ONE CUSTOMER
 * LINK AND ONE EVENT, including two conversions racing. Around it, what the
 * hardening review will challenge (P03.H): a replayed submission, a verified
 * company number already held, two workspaces with the same company number,
 * private records kept out of lists and suggestions, Cyrillic names, a shared
 * mailbox, and a workspace that does not hold CRM.
 *
 * Contexts come from the same reader the request builders use
 * (`resolveTenantContext`), never from hand-set permissions or modules.
 */
import { PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { withSeatsFor } from '../helpers/module-seats';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import {
    assignCrmLead,
    convertCrmLead,
    createCrmLead,
    disqualifyCrmLead,
    getCrmLead,
    listCrmLeads,
    qualifyCrmLead,
    suggestCrmLeadMatches,
} from '@/app-layer/usecases/crm/leads';
import {
    addCrmIdentifier,
    createCrmAccount,
    getCrmAccount,
    listCrmAccounts,
    updateCrmAccount,
    verifyCrmIdentifier,
} from '@/app-layer/usecases/crm/accounts';
import { createCrmPerson, getCrmPerson, listCrmPeople, updateCrmPerson } from '@/app-layer/usecases/crm/people';
import { createCrmDeal } from '@/app-layer/usecases/crm/deals';
import { moveCrmDeal } from '@/app-layer/usecases/crm/deal-moves';
import { addCrmNote, listCrmTimeline } from '@/app-layer/usecases/crm/timeline';
import { listAssignableUsers } from '@/app-layer/usecases/tenant-admin';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `crm-a-${SUITE}`;
const ORG_B = `crm-b-${SUITE}`;
const ORG_C = `crm-c-${SUITE}`;
/** Holds CRM. Where the sellers work. */
const T1 = `crm-t1-${SUITE}`;
/** Another organization's workspace holding CRM: the same company may live here too. */
const T2 = `crm-t2-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T3 = `crm-t3-${SUITE}`;
const TENANTS = [T1, T2, T3];
const ORGS = [ORG_A, ORG_B, ORG_C];

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'owner' | 'seller1' | 'seller2' | 'reader' | 'owner2' | 'owner3', string> = {
    owner: '',
    seller1: '',
    seller2: '',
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

const timelineCount = (where: Record<string, unknown>) =>
    prisma.crmTimelineEvent.count({ where: { tenantId: T1, ...where } });

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    for (const slug of ORGS) {
        orgId[slug] = (await prisma.organization.create({ data: { name: slug, slug } })).id;
    }
    await prisma.organizationModuleGrant.createMany({
        data: [
            { organizationId: orgId[ORG_A], module: 'CRM' },
            { organizationId: orgId[ORG_B], module: 'CRM' },
        ],
    });
    const orgOf: Record<string, string> = { [T1]: ORG_A, [T2]: ORG_B, [T3]: ORG_C };
    for (const t of TENANTS) {
        await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId[orgOf[t]] } });
    }
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `crm-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CRM ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.seller1, role: Role.EDITOR },
            { tenantId: T1, userId: user.seller2, role: Role.EDITOR },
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
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
    await prisma.crmStageChange.deleteMany(inTenants);
    await prisma.crmDeal.deleteMany(inTenants);
    await prisma.crmStage.deleteMany(inTenants);
    await prisma.crmPipeline.deleteMany(inTenants);
    await prisma.crmTimelineEvent.deleteMany(inTenants);
    await prisma.crmLead.deleteMany(inTenants);
    await prisma.crmAccountPerson.deleteMany(inTenants);
    await prisma.crmIdentifier.deleteMany(inTenants);
    await prisma.crmPerson.deleteMany(inTenants);
    await prisma.crmAccount.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    const userIds = Object.values(user);
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describe('a replayed submission', () => {
    it('is one lead, owned by its creator, recorded created once, even when the two arrive together; another lead under its key is refused', async () => {
        const seller = await ctxOf(T1, user.seller1);
        const key = `form-replay-${SUITE}`;
        const input = { personName: 'Мария Иванова', email: 'maria@example.test', submissionKey: key };
        const [a, b] = await Promise.all([createCrmLead(seller, input), createCrmLead(seller, input)]);
        expect(a.lead.id).toBe(b.lead.id);
        expect([a.replayed, b.replayed].sort()).toEqual([false, true]);
        // The same key with another lead, or from another seller, is refused and names nothing.
        await expect(createCrmLead(seller, { ...input, personName: 'Someone else' })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'CRM_LEAD_KEY_REUSED' },
        });
        await expect(createCrmLead(await ctxOf(T1, user.seller2), input)).rejects.toMatchObject({
            status: 409,
            details: { reason: 'CRM_LEAD_KEY_REUSED' },
        });
        expect(await createCrmLead(seller, input)).toMatchObject({ replayed: true, lead: { id: a.lead.id } });
        expect(a.lead.ownerUserId).toBe(user.seller1);
        expect(await prisma.crmLead.count({ where: { tenantId: T1, submissionKey: key } })).toBe(1);
        expect(await timelineCount({ leadId: a.lead.id, kind: 'LEAD_CREATED' })).toBe(1);
        expect(await timelineCount({ leadId: a.lead.id, kind: 'LEAD_ASSIGNED' })).toBe(1);
    });
});

describe('converting a lead', () => {
    it('keeps one customer link and one event when it is repeated', async () => {
        const seller = await ctxOf(T1, user.seller1);
        const { lead } = await createCrmLead(seller, {
            companyName: 'Repeat Trading Ltd',
            personName: 'Ana Petrova',
            phone: '+359 2 123 4567',
            companyNumber: '201 234 567',
            companyJurisdiction: 'bg',
        });
        const first = await convertCrmLead(seller, lead.id, { version: lead.version });
        expect(first).toMatchObject({ replayed: false, accountCreated: true, personCreated: true });
        const second = await convertCrmLead(seller, lead.id, { version: lead.version });
        expect(second).toMatchObject({ replayed: true, accountId: first.accountId, personId: first.personId });

        expect(await timelineCount({ leadId: lead.id, kind: 'LEAD_CONVERTED' })).toBe(1);
        expect(await prisma.crmLead.count({ where: { tenantId: T1, convertedAccountId: first.accountId } })).toBe(1);
        const profile = await getCrmAccount(seller, first.accountId);
        expect(profile).toMatchObject({ name: 'Repeat Trading Ltd', status: 'CUSTOMER', ownerUserId: user.seller1 });
        expect(profile.convertedFromLeadIds).toEqual([lead.id]);
        expect(profile.people.map((p) => p.personId)).toEqual([first.personId]);
        expect(profile.identifiers).toEqual([
            expect.objectContaining({ kind: 'COMPANY_NUMBER', jurisdiction: 'BG', value: '201234567', verified: false }),
        ]);
        const after = await getCrmLead(seller, lead.id);
        expect(after).toMatchObject({ status: 'CONVERTED', convertedAccountId: first.accountId });
    });

    it('converts once when two conversions race; the other returns the same customer', async () => {
        const seller = await ctxOf(T1, user.seller1);
        const manager = await ctxOf(T1, user.owner);
        const { lead } = await createCrmLead(seller, { companyName: 'Race Conditions OOD', personName: 'Ivan Race' });
        const results = await Promise.all([
            convertCrmLead(seller, lead.id, { version: lead.version }),
            convertCrmLead(manager, lead.id, { version: lead.version }),
        ]);
        expect(new Set(results.map((r) => r.accountId)).size).toBe(1);
        expect(results.map((r) => r.replayed).sort()).toEqual([false, true]);
        expect(await prisma.crmAccount.count({ where: { tenantId: T1, name: 'Race Conditions OOD' } })).toBe(1);
        expect(await prisma.crmPerson.count({ where: { tenantId: T1, fullName: 'Ivan Race' } })).toBe(1);
        expect(await timelineCount({ leadId: lead.id, kind: 'LEAD_CONVERTED' })).toBe(1);
    });

    it('refuses a new customer whose company number another account carries verified, and converts into that one', async () => {
        const seller = await ctxOf(T1, user.seller1);
        const existing = await createCrmAccount(seller, {
            name: 'Verified Holding AD',
            identifiers: [{ kind: 'COMPANY_NUMBER', jurisdiction: 'BG', value: '831641791' }],
        });
        const [identifier] = (await getCrmAccount(seller, existing.id)).identifiers;
        await verifyCrmIdentifier(seller, identifier.id);

        const { lead } = await createCrmLead(seller, {
            companyName: 'Verified Holding',
            companyNumber: 'BG831641791',
            companyJurisdiction: 'BG',
        });
        await expect(convertCrmLead(seller, lead.id, { version: lead.version })).rejects.toMatchObject({
            details: { reason: 'CRM_VERIFIED_ACCOUNT_EXISTS', accountId: existing.id },
        });
        // Nothing was written by the refused attempt: the claim rolled back with it.
        const unchanged = await getCrmLead(seller, lead.id);
        expect(unchanged).toMatchObject({ status: 'NEW', version: lead.version });

        const suggestions = await suggestCrmLeadMatches(seller, lead.id);
        expect(suggestions.accounts[0]).toEqual({ id: existing.id, name: 'Verified Holding AD', basis: 'VERIFIED_COMPANY_NUMBER' });

        const done = await convertCrmLead(seller, lead.id, { version: lead.version, accountId: existing.id });
        expect(done).toMatchObject({ accountId: existing.id, accountCreated: false });
        expect((await getCrmAccount(seller, existing.id)).status).toBe('CUSTOMER');
    });

    it('refuses a disqualified lead, a stale version, and a lead the seller does not own', async () => {
        const seller1 = await ctxOf(T1, user.seller1);
        const seller2 = await ctxOf(T1, user.seller2);
        const { lead } = await createCrmLead(seller1, { companyName: 'Closed Deal EOOD' });
        await expect(convertCrmLead(seller1, lead.id, { version: lead.version + 5 })).rejects.toMatchObject({
            details: { reason: 'CRM_STALE_VERSION' },
        });
        // Another seller cannot even see it.
        await expect(convertCrmLead(seller2, lead.id, { version: lead.version })).rejects.toThrow(/not found/i);
        const closed = await disqualifyCrmLead(seller1, lead.id, { version: lead.version, reason: 'NOT_A_FIT' });
        expect(closed).toMatchObject({ status: 'DISQUALIFIED', disqualifiedReason: 'NOT_A_FIT' });
        await expect(convertCrmLead(seller1, lead.id, { version: closed.version })).rejects.toMatchObject({
            details: { reason: 'CRM_LEAD_DISQUALIFIED' },
        });
    });
});

describe('company identifiers', () => {
    it('two workspaces may hold the same verified company number; one workspace holds it once', async () => {
        const t1 = await ctxOf(T1, user.seller1);
        const t2 = await ctxOf(T2, user.owner2);
        const number = { kind: 'COMPANY_NUMBER' as const, jurisdiction: 'BG', value: '175074752' };
        const a = await createCrmAccount(t1, { name: 'Same Number One', identifiers: [number] });
        const b = await createCrmAccount(t2, { name: 'Same Number Elsewhere', identifiers: [number] });
        await verifyCrmIdentifier(t1, (await getCrmAccount(t1, a.id)).identifiers[0].id);
        await verifyCrmIdentifier(t2, (await getCrmAccount(t2, b.id)).identifiers[0].id);

        const dup = await createCrmAccount(t1, { name: 'Same Number Two' });
        const claim = await addCrmIdentifier(t1, dup.id, { kind: 'COMPANY_NUMBER', jurisdiction: 'BG', value: '175 074 752' });
        expect(claim).toMatchObject({ value: '175074752', verified: false });
        await expect(verifyCrmIdentifier(t1, claim.id)).rejects.toMatchObject({
            details: { reason: 'CRM_VERIFIED_IDENTIFIER_TAKEN', accountId: a.id },
        });
        // T2's lead never sees T1's account, and the reverse.
        await expect(getCrmAccount(t2, a.id)).rejects.toThrow(/not found/i);
    });
});

describe('private records', () => {
    it('stay out of other sellers’ lists, profiles and suggestions, and are named to nobody', async () => {
        const seller1 = await ctxOf(T1, user.seller1);
        const seller2 = await ctxOf(T1, user.seller2);
        const mine = await createCrmAccount(seller1, {
            name: 'Quiet Ventures Ltd',
            visibility: 'PRIVATE',
            identifiers: [{ kind: 'VAT_NUMBER', jurisdiction: 'BG', value: 'BG204000111' }],
        });
        expect((await listCrmAccounts(seller1, { q: 'quiet' })).items.map((a) => a.id)).toEqual([mine.id]);
        expect((await listCrmAccounts(seller2, { q: 'quiet' })).items).toEqual([]);
        // Asked for by its id it is just as absent, beside one that everybody sees (#6958).
        const shared = await createCrmAccount(seller2, { name: 'Loud Ventures Ltd' });
        const byId = async (who: RequestContext) => (await listCrmAccounts(who, { ids: [mine.id, shared.id] })).items.map((a) => a.id).sort();
        expect(await byId(seller1)).toEqual([mine.id, shared.id].sort());
        expect(await byId(seller2)).toEqual([shared.id]);
        expect((await listCrmAccounts(seller1, { ids: [mine.id], status: 'INACTIVE' })).items).toEqual([]);
        await expect(getCrmAccount(seller2, mine.id)).rejects.toThrow(/not found/i);
        await expect(
            updateCrmAccount(seller2, mine.id, { version: mine.version, name: 'Taken over' }),
        ).rejects.toThrow(/not found/i);

        const { lead: lead2 } = await createCrmLead(seller2, { companyName: 'Quiet Ventures' });
        const { lead: lead1 } = await createCrmLead(seller1, { companyName: 'Quiet Ventures' });
        expect((await suggestCrmLeadMatches(seller2, lead2.id)).accounts.map((a) => a.id)).not.toContain(mine.id);
        expect((await suggestCrmLeadMatches(seller1, lead1.id)).accounts).toEqual([
            expect.objectContaining({ id: mine.id, basis: 'NAME_SIMILARITY' }),
        ]);

        // A private record belongs to the person who keeps it.
        await expect(
            createCrmAccount(seller1, { name: 'Not mine to hide', visibility: 'PRIVATE', ownerUserId: user.seller2 }),
        ).rejects.toMatchObject({ details: { reason: 'CRM_PRIVATE_OWNER_SELF' } });
    });

    it('a verified holder the caller cannot see blocks a duplicate without being named', async () => {
        const seller1 = await ctxOf(T1, user.seller1);
        const seller2 = await ctxOf(T1, user.seller2);
        const hidden = await createCrmAccount(seller1, {
            name: 'Hidden Verified EAD',
            visibility: 'PRIVATE',
            identifiers: [{ kind: 'COMPANY_NUMBER', jurisdiction: 'BG', value: '999888777' }],
        });
        await verifyCrmIdentifier(seller1, (await getCrmAccount(seller1, hidden.id)).identifiers[0].id);
        const { lead } = await createCrmLead(seller2, {
            companyName: 'Hidden Verified',
            companyNumber: '999888777',
            companyJurisdiction: 'BG',
        });
        const refusal = await convertCrmLead(seller2, lead.id, { version: lead.version }).catch((e) => e);
        expect(refusal.details).toEqual({ reason: 'CRM_VERIFIED_ACCOUNT_EXISTS' });
        expect((await suggestCrmLeadMatches(seller2, lead.id)).accounts).toEqual([]);
    });
});

describe('who sees a team record, and who owns it', () => {
    const denials = (entityId: string) =>
        prisma.auditLog.count({ where: { tenantId: T1, action: 'AUTHZ_DENIED', entityId } });

    it('is decided by its owner or a sales manager, never by another seller; everybody keeps editing the rest', async () => {
        const seller1 = await ctxOf(T1, user.seller1);
        const seller2 = await ctxOf(T1, user.seller2);
        const account = await createCrmAccount(seller1, { name: 'Shared Harbour Ltd' });
        const person = await createCrmPerson(seller1, { fullName: 'Shared Contact' });

        for (const change of [
            { visibility: 'PRIVATE' as const, ownerUserId: user.seller2 },
            { ownerUserId: user.seller2 },
            { ownerUserId: null },
        ]) {
            await expect(updateCrmAccount(seller2, account.id, { version: account.version, ...change })).rejects.toMatchObject({
                status: 403,
                details: { reason: 'CRM_RECORD_NOT_YOURS' },
            });
            await expect(updateCrmPerson(seller2, person.id, { version: person.version, ...change })).rejects.toMatchObject({
                status: 403,
                details: { reason: 'CRM_RECORD_NOT_YOURS' },
            });
        }
        expect(await denials(account.id)).toBe(3);
        expect(await denials(person.id)).toBe(3);
        expect(await getCrmAccount(seller1, account.id)).toMatchObject({ visibility: 'TEAM', ownerUserId: user.seller1, version: account.version });
        expect(await getCrmPerson(seller1, person.id)).toMatchObject({ visibility: 'TEAM', ownerUserId: user.seller1, version: person.version });

        // A colleague still edits a team record, also when the form repeats its visibility and owner.
        const renamed = await updateCrmAccount(seller2, account.id, {
            version: account.version,
            name: 'Shared Harbour EOOD',
            visibility: 'TEAM',
            ownerUserId: user.seller1,
        });
        expect(renamed).toMatchObject({ name: 'Shared Harbour EOOD', ownerUserId: user.seller1 });

        // The owner makes it private, and the team's again.
        const hidden = await updateCrmAccount(seller1, account.id, { version: renamed.version, visibility: 'PRIVATE' });
        expect(hidden).toMatchObject({ visibility: 'PRIVATE', ownerUserId: user.seller1 });
        const shared = await updateCrmAccount(seller1, account.id, { version: hidden.version, visibility: 'TEAM' });

        // A sales manager gives it to somebody else.
        const manager = await ctxOf(T1, user.owner);
        const given = await updateCrmAccount(manager, account.id, { version: shared.version, ownerUserId: user.seller2 });
        expect(given.ownerUserId).toBe(user.seller2);
        const givenPerson = await updateCrmPerson(manager, person.id, { version: person.version, ownerUserId: user.seller2 });
        expect(givenPerson.ownerUserId).toBe(user.seller2);
    });

    it('a record nobody owns is given by a sales manager, not claimed', async () => {
        const seller2 = await ctxOf(T1, user.seller2);
        const manager = await ctxOf(T1, user.owner);
        const account = await createCrmAccount(manager, { name: 'Orphaned Works Ltd' });
        await prisma.crmAccount.update({ where: { id: account.id }, data: { ownerUserId: null } });
        await expect(
            updateCrmAccount(seller2, account.id, { version: account.version, visibility: 'PRIVATE' }),
        ).rejects.toMatchObject({ details: { reason: 'CRM_RECORD_NOT_YOURS' } });
        await expect(
            updateCrmAccount(seller2, account.id, { version: account.version, ownerUserId: user.seller2 }),
        ).rejects.toMatchObject({ details: { reason: 'CRM_RECORD_NOT_YOURS' } });
        const given = await updateCrmAccount(manager, account.id, { version: account.version, ownerUserId: user.seller2 });
        expect(given.ownerUserId).toBe(user.seller2);
    });

    it('an account a colleague has an open deal at stays the team’s, whoever asks', async () => {
        const seller1 = await ctxOf(T1, user.seller1);
        const seller2 = await ctxOf(T1, user.seller2);
        const account = await createCrmAccount(seller1, { name: 'Two Sellers Ltd' });
        await createCrmDeal(seller1, { accountId: account.id, title: 'Mine', amount: '100.00' });
        const { deal: theirs } = await createCrmDeal(seller2, { accountId: account.id, title: 'Theirs', amount: '100.00' });
        await expect(
            updateCrmAccount(seller1, account.id, { version: account.version, visibility: 'PRIVATE' }),
        ).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_ACCOUNT_HAS_OTHERS_DEALS' } });
        expect((await getCrmAccount(seller2, account.id)).visibility).toBe('TEAM');

        // Closed, it holds nobody's open work; the owner's own open deal never did.
        const lost = await prisma.crmStage.findFirstOrThrow({ where: { tenantId: T1, kind: 'LOST', pipelineId: theirs.pipelineId } });
        await moveCrmDeal(seller2, theirs.id, {
            toStageId: lost.id,
            expectedVersion: theirs.version,
            commandId: randomUUID(),
            lostReason: 'PRICE',
        });
        const hidden = await updateCrmAccount(seller1, account.id, { version: account.version, visibility: 'PRIVATE' });
        expect(hidden.visibility).toBe('PRIVATE');
    });
});

describe('names and contact details', () => {
    it('Cyrillic and accented names are found whatever the case; a look-alike is only a suggestion', async () => {
        const seller = await ctxOf(T1, user.seller1);
        const account = await createCrmAccount(seller, { name: 'Булгарталк ООД' });
        const accented = await createCrmAccount(seller, { name: 'Café Résumé SARL' });
        expect((await listCrmAccounts(seller, { q: 'БУЛГАРТАЛК' })).items.map((a) => a.id)).toEqual([account.id]);
        expect((await listCrmAccounts(seller, { q: 'cafe resume' })).items.map((a) => a.id)).toEqual([accented.id]);

        const { lead } = await createCrmLead(seller, { companyName: 'Булгарталк' });
        const suggestions = await suggestCrmLeadMatches(seller, lead.id);
        expect(suggestions.accounts).toEqual([expect.objectContaining({ id: account.id, basis: 'NAME_SIMILARITY' })]);
        // Converting without choosing it makes a new customer: a suggestion is never applied.
        const done = await convertCrmLead(seller, lead.id, { version: lead.version });
        expect(done.accountId).not.toBe(account.id);
    });

    it('a shared mailbox is two people, offered as a suggestion, never one person', async () => {
        const seller = await ctxOf(T1, user.seller1);
        const shared = `office-${SUITE}@example.test`;
        const p1 = await createCrmPerson(seller, { fullName: 'Petar Georgiev', email: shared });
        const p2 = await createCrmPerson(seller, { fullName: 'Elena Dimitrova', email: shared.toUpperCase() });
        expect(p1.id).not.toBe(p2.id);
        const { lead } = await createCrmLead(seller, { personName: 'Someone New', email: shared });
        const people = (await suggestCrmLeadMatches(seller, lead.id)).people;
        expect(people.filter((p) => p.basis === 'SAME_EMAIL').map((p) => p.id).sort()).toEqual([p1.id, p2.id].sort());
        // Converting creates a third person rather than adopting either.
        const done = await convertCrmLead(seller, lead.id, { version: lead.version, accountName: 'Shared Office Co' });
        expect([p1.id, p2.id]).not.toContain(done.personId);
    });

    it('an address and a number are encrypted at rest and hashed in CRM’s own domain', async () => {
        const seller = await ctxOf(T1, user.seller1);
        const email = `stored-${SUITE}@example.test`;
        const person = await createCrmPerson(seller, { fullName: 'Stored Person', email, phone: '+359 88 123 4567' });
        expect(person).toMatchObject({ emailAddress: email, phoneNumber: '+359 88 123 4567' });
        const [raw] = await prisma.$queryRaw<{ emailAddress: string; phoneNumber: string; emailHash: string }[]>`
            SELECT "emailAddress", "phoneNumber", "emailHash" FROM "CrmPerson" WHERE id = ${person.id}`;
        expect(raw.emailAddress).toMatch(/^v[12]:/);
        expect(raw.phoneNumber).toMatch(/^v[12]:/);
        expect(raw.emailHash).not.toBe(hashForLookup(email));
        expect((await getCrmPerson(seller, person.id)).emailAddress).toBe(email);
        await expect(createCrmPerson(seller, { fullName: 'Bad Address', email: 'not-an-address' })).rejects.toMatchObject({
            details: { reason: 'CRM_EMAIL_INVALID' },
        });
    });
});

describe('who works a lead', () => {
    it('a seller sees and works their own leads; the review queue and assignment are a manager’s', async () => {
        const seller1 = await ctxOf(T1, user.seller1);
        const seller2 = await ctxOf(T1, user.seller2);
        const manager = await ctxOf(T1, user.owner);
        const reader = await ctxOf(T1, user.reader);

        const { lead } = await createCrmLead(seller1, { companyName: 'Queue Me Ltd', ownerUserId: null });
        expect(lead.ownerUserId).toBeNull();
        expect((await listCrmLeads(seller1, { queue: 'unassigned' })).items.map((l) => l.id)).not.toContain(lead.id);
        expect((await listCrmLeads(manager, { queue: 'unassigned' })).items.map((l) => l.id)).toContain(lead.id);

        await expect(assignCrmLead(seller1, lead.id, { ownerUserId: user.seller1, version: lead.version })).rejects.toMatchObject({
            details: { reason: 'CRM_TEAM_MANAGE_REQUIRED' },
        });
        await expect(assignCrmLead(manager, lead.id, { ownerUserId: user.owner3, version: lead.version })).rejects.toMatchObject({
            details: { reason: 'CRM_OWNER_NOT_MEMBER' },
        });
        // Nor to somebody without a seat, where CRM is bought by the seat (#6939). A key is not told why.
        await withSeatsFor(prisma, manager.tenantId, 'CRM', [manager.userId as string], async () => {
            const give = (ctx: typeof manager) => assignCrmLead(ctx, lead.id, { ownerUserId: user.seller2, version: lead.version });
            await expect(give(manager)).rejects.toMatchObject({ status: 400, details: { reason: 'CRM_PERSON_WITHOUT_SEAT' } });
            await expect(give({ ...manager, apiKeyId: 'a-key' })).rejects.toMatchObject({ status: 400, details: { reason: 'CRM_OWNER_NOT_MEMBER' } });
        });
        // The picker's list marks them, for whoever holds CRM and only while seats are counted.
        const marked = async (ctx: typeof manager) => (await listAssignableUsers(ctx, { seatsOf: 'CRM' })).filter((u) => u.withoutSeat).map((u) => u.id);
        await withSeatsFor(prisma, manager.tenantId, 'CRM', [manager.userId as string, user.seller1], async () => {
            expect(await marked(manager)).toEqual(expect.arrayContaining([user.seller2]));
            expect(await marked(manager)).not.toContain(user.seller1);
            expect(await marked({ ...manager, heldModules: [] })).toEqual([]);
        });
        expect(await marked(manager)).toEqual([]);
        // A lead of somebody whose seat went gives its customer and person to whoever converts it.
        const { lead: left } = await createCrmLead(manager, { companyName: 'Left Behind Ltd', personName: 'Vera Todorova', ownerUserId: user.seller2 });
        const over = await withSeatsFor(prisma, manager.tenantId, 'CRM', [manager.userId as string], () => convertCrmLead(manager, left.id, { version: left.version }));
        expect((await getCrmAccount(manager, over.accountId)).ownerUserId).toBe(manager.userId);
        const assigned = await assignCrmLead(manager, lead.id, { ownerUserId: user.seller2, version: lead.version });
        expect(assigned.ownerUserId).toBe(user.seller2);
        expect((await listCrmLeads(seller2, { queue: 'mine' })).items.map((l) => l.id)).toContain(lead.id);
        await expect(getCrmLead(seller1, lead.id)).rejects.toThrow(/not found/i);

        const qualified = await qualifyCrmLead(seller2, lead.id, { version: assigned.version });
        expect(qualified.status).toBe('QUALIFIED');
        await addCrmNote(seller2, { leadId: lead.id }, 'Called <b>back</b> on Monday');
        const timeline = await listCrmTimeline(seller2, { leadId: lead.id });
        expect(timeline.items.map((e) => e.kind)).toEqual(['NOTE', 'LEAD_QUALIFIED', 'LEAD_ASSIGNED', 'LEAD_CREATED']);
        expect(timeline.items[0].body).toBe('Called back on Monday');

        // A reader holds crm.view only: no lead of their own, and refused (and recorded) when writing.
        expect((await listCrmLeads(reader)).items).toEqual([]);
        await expect(createCrmLead(reader, { companyName: 'Nope' })).rejects.toMatchObject({
            details: { reason: 'CRM_LEADS_MANAGE_REQUIRED' },
        });
        const denial = await prisma.auditLog.findFirst({
            where: { tenantId: T1, userId: user.reader, action: 'AUTHZ_DENIED', entity: 'CrmLead' },
        });
        expect(denial).not.toBeNull();
    });
});

describe('two workspaces, with row-level security live', () => {
    it('reads none of another workspace\'s CRM rows and writes none into it, in every CRM table', async () => {
        const seller = await ctxOf(T1, user.seller1);
        const other = await ctxOf(T2, user.owner2);
        const { lead } = await createCrmLead(seller, {
            companyName: 'Isolated Ltd',
            personName: 'Isolated Person',
            email: 'isolated@isolated.example',
            companyNumber: '204000111',
            companyJurisdiction: 'BG',
        });
        const done = await convertCrmLead(seller, lead.id, { version: lead.version });
        await addCrmNote(seller, { accountId: done.accountId }, 'Only T1 reads this');

        const counts = (ctx: RequestContext) =>
            runInTenantContext(ctx, async (db) => ({
                accounts: await db.crmAccount.count({ where: { id: done.accountId } }),
                people: await db.crmPerson.count({ where: { id: done.personId ?? '' } }),
                links: await db.crmAccountPerson.count({ where: { accountId: done.accountId } }),
                identifiers: await db.crmIdentifier.count({ where: { accountId: done.accountId } }),
                leads: await db.crmLead.count({ where: { id: lead.id } }),
                timeline: await db.crmTimelineEvent.count({ where: { accountId: done.accountId } }),
            }));
        const mine = await counts(seller);
        expect(Object.values(mine).every((n) => n > 0)).toBe(true);
        expect(await counts(other)).toEqual({ accounts: 0, people: 0, links: 0, identifiers: 0, leads: 0, timeline: 0 });

        // Even naming T1 explicitly, T2's transaction neither changes nor adds a T1 row.
        const changed = await runInTenantContext(other, (db) =>
            db.crmAccount.updateMany({ where: { id: done.accountId }, data: { name: 'Hijacked' } }),
        );
        expect(changed.count).toBe(0);
        await expect(
            runInTenantContext(other, (db) =>
                db.crmLead.create({ data: { tenantId: T1, companyName: 'Planted', companyNameKey: 'planted' } }),
            ),
        ).rejects.toThrow(/row-level security/i);
        await expect(
            runInTenantContext(other, (db) =>
                db.crmTimelineEvent.create({ data: { tenantId: T1, kind: 'NOTE', accountId: done.accountId } }),
            ),
        ).rejects.toThrow(/row-level security|foreign key/i);
        expect((await getCrmAccount(seller, done.accountId)).name).toBe('Isolated Ltd');
    });
});

describe('where CRM is not held', () => {
    it('every CRM read and write is not found, and the database shows no CRM row to a context without CRM', async () => {
        const off = await ctxOf(T3, user.owner3);
        expect(off.heldModules).toEqual([]);
        expect(off.appPermissions.crm.view).toBe(false);
        await expect(listCrmAccounts(off)).rejects.toMatchObject({ details: { reason: 'MODULE_NOT_GRANTED' } });
        await expect(listCrmLeads(off)).rejects.toMatchObject({ details: { reason: 'MODULE_NOT_GRANTED' } });
        await expect(listCrmPeople(off)).rejects.toMatchObject({ details: { reason: 'MODULE_NOT_GRANTED' } });
        await expect(createCrmLead(off, { companyName: 'Nope' })).rejects.toMatchObject({
            details: { reason: 'MODULE_NOT_GRANTED' },
        });

        // T1's own rows, read in T1 by a context that does not carry CRM.
        const seller = await ctxOf(T1, user.seller1);
        expect(await runInTenantContext(seller, (db) => db.crmAccount.count())).toBeGreaterThan(0);
        const stripped = { ...seller, heldModules: [] as const };
        expect(await runInTenantContext(stripped, (db) => db.crmAccount.count())).toBe(0);
        await expect(
            runInTenantContext(stripped, (db) =>
                db.crmAccount.create({ data: { tenantId: T1, name: 'Sneaked in', nameKey: 'sneaked in' } }),
            ),
        ).rejects.toThrow(/row-level security/i);
    });
});

describe('what the database holds to', () => {
    it('keeps a converted lead converted and the timeline append only, for the application role', async () => {
        const seller = await ctxOf(T1, user.seller1);
        const { lead } = await createCrmLead(seller, { companyName: 'Final Answer Ltd', personName: 'Final Person' });
        const done = await convertCrmLead(seller, lead.id, { version: lead.version });
        await expect(
            runInTenantContext(seller, (db) =>
                db.crmLead.updateMany({ where: { id: lead.id }, data: { convertedAccountId: null, status: 'QUALIFIED' } }),
            ),
        ).rejects.toThrow(/CRM_LEAD_CONVERSION_FINAL/);
        const note = await addCrmNote(seller, { accountId: done.accountId }, 'Kick-off booked');
        const [raw] = await prisma.$queryRaw<{ body: string }[]>`SELECT body FROM "CrmTimelineEvent" WHERE id = ${note.id}`;
        expect(raw.body).toMatch(/^v[12]:/);
        await expect(
            runInTenantContext(seller, (db) =>
                db.crmTimelineEvent.updateMany({ where: { id: note.id }, data: { dataJson: { edited: true } } }),
            ),
        ).rejects.toThrow(/CRM_TIMELINE_APPEND_ONLY/);
        await expect(
            runInTenantContext(seller, (db) => db.crmTimelineEvent.deleteMany({ where: { id: note.id } })),
        ).rejects.toThrow(/permission denied/i);
        await expect(
            runInTenantContext(seller, (db) =>
                db.crmTimelineEvent.create({ data: { tenantId: T1, kind: 'LEAD_CONVERTED', leadId: lead.id } }),
            ),
        ).rejects.toThrow(/CrmTimelineEvent_one_conversion_per_lead|Unique constraint/i);
    });
});
