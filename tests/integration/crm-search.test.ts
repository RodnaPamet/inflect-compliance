/**
 * P03.2 — CRM SEARCH (Inflect Business), against the real database with
 * row-level security live.
 *
 * What the hardening review will challenge (P03.H): Cyrillic and accented
 * names, private records kept out of search, an address matched by its hash
 * and never by part of it, two workspaces holding the same company number, a
 * lead seen only by its owner or a sales manager, and a workspace that does
 * not hold CRM. A hit never carries a contact detail.
 *
 * Contexts come from the same reader the request builders use
 * (`resolveTenantContext`), never from hand-set permissions or modules.
 */
import { PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmPerson } from '@/app-layer/usecases/crm/people';
import { createCrmLead, listCrmLeads } from '@/app-layer/usecases/crm/leads';
import { getCrmOverview } from '@/app-layer/usecases/crm/overview';
import { createCrmDeal } from '@/app-layer/usecases/crm/deals';
import { quickSearchCrm, searchCrm, type CrmSearchResult } from '@/app-layer/usecases/crm/search';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `crms-a-${SUITE}`;
const ORG_B = `crms-b-${SUITE}`;
const ORG_C = `crms-c-${SUITE}`;
const T1 = `crms-t1-${SUITE}`;
/** Another organization's workspace holding CRM, with the same company. */
const T2 = `crms-t2-${SUITE}`;
/** Flagged, but no grant: CRM is off. */
const T3 = `crms-t3-${SUITE}`;
const TENANTS = [T1, T2, T3];
const ORGS = [ORG_A, ORG_B, ORG_C];

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'owner' | 'seller1' | 'seller2' | 'owner2' | 'owner3', string> = {
    owner: '',
    seller1: '',
    seller2: '',
    owner2: '',
    owner3: '',
};
const id: Record<string, string> = {};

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

const titles = (hits: { title: string }[]) => hits.map((h) => h.title).sort();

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
        const email = `crms-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CRM ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.seller1, role: Role.EDITOR },
            { tenantId: T1, userId: user.seller2, role: Role.EDITOR },
            { tenantId: T2, userId: user.owner2, role: Role.OWNER },
            { tenantId: T3, userId: user.owner3, role: Role.OWNER },
        ],
    });

    const seller1 = await ctxOf(T1, user.seller1);
    const bgNumber = { kind: 'COMPANY_NUMBER' as const, jurisdiction: 'BG', value: '201 999 888' };
    id.petrovT1 = (await createCrmAccount(seller1, { name: 'ЕТ Петров', identifiers: [bgNumber] })).id;
    id.muller = (await createCrmAccount(seller1, { name: 'Müller Logistik GmbH' })).id;
    id.secretAccount = (await createCrmAccount(seller1, { name: 'Тайна ООД', visibility: 'PRIVATE' })).id;
    id.maria = (await createCrmPerson(seller1, { fullName: 'Мария Петрова', email: 'maria.petrova@example.test' })).id;
    id.hidden = (
        await createCrmPerson(seller1, { fullName: 'Скрит Петров', email: 'hidden@example.test', visibility: 'PRIVATE' })
    ).id;
    id.lead = (
        await createCrmLead(seller1, {
            companyName: 'Петров Консулт',
            personName: 'Георги Петров',
            companyNumber: '201777666',
            companyJurisdiction: 'BG',
        })
    ).lead.id;
    for (const name of ['Trunc Alpha', 'Trunc Beta', 'Trunc Gamma']) await createCrmAccount(seller1, { name });
    const deal = async (ctx: RequestContext, accountId: string, title: string) => (await createCrmDeal(ctx, { accountId, title, amount: '1200' })).deal.id;
    id.deal = await deal(seller1, id.petrovT1, 'Годишна поддръжка');
    id.dealLatin = await deal(seller1, id.muller, 'Café Zürich rollout');
    id.dealPrivate = await deal(seller1, id.secretAccount, 'Поверителна поддръжка');

    const owner2 = await ctxOf(T2, user.owner2);
    id.petrovT2 = (await createCrmAccount(owner2, { name: 'ЕТ Петров', identifiers: [bgNumber] })).id;
    id.dealT2 = await deal(owner2, id.petrovT2, 'Поддръжка');
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.crmTimelineEvent.deleteMany(inTenants);
    await prisma.crmLead.deleteMany(inTenants);
    await prisma.crmStageChange.deleteMany(inTenants);
    await prisma.crmDeal.deleteMany(inTenants);
    await prisma.crmStage.deleteMany(inTenants);
    await prisma.crmPipeline.deleteMany(inTenants);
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

describe('names', () => {
    it('finds Cyrillic names whatever their case, and only what the caller may see', async () => {
        const seller2 = await ctxOf(T1, user.seller2);
        for (const q of ['петров', 'ПЕТРОВ', '  Петров ']) {
            const r = await searchCrm(seller2, q);
            expect(r.accounts.map((h) => h.id)).toEqual([id.petrovT1]);
            expect(r.accounts[0]).toMatchObject({ basis: ['NAME'], status: 'PROSPECT' });
            // Мария Петрова is the team's; Скрит Петров is seller1's private record.
            expect(r.people.map((h) => h.id)).toEqual([id.maria]);
            // The lead is seller1's, and seller2 is no sales manager.
            expect(r.leads).toEqual([]);
        }
    });

    it('folds Latin accents', async () => {
        const seller2 = await ctxOf(T1, user.seller2);
        expect((await searchCrm(seller2, 'muller logistik')).accounts.map((h) => h.id)).toEqual([id.muller]);
        expect((await searchCrm(seller2, 'MÜLLER')).accounts.map((h) => h.id)).toEqual([id.muller]);
    });

    it('shows a private record to its owner alone, and never counts it for anybody else', async () => {
        const seller1 = await ctxOf(T1, user.seller1);
        const seller2 = await ctxOf(T1, user.seller2);
        const owner = await ctxOf(T1, user.owner);
        expect(titles((await searchCrm(seller1, 'петров')).people)).toEqual(['Мария Петрова', 'Скрит Петров']);
        expect((await searchCrm(seller1, 'тайна')).accounts.map((h) => h.id)).toEqual([id.secretAccount]);
        for (const ctx of [seller2, owner]) {
            const r = await searchCrm(ctx, 'тайна');
            expect(r.accounts).toEqual([]);
            expect(r.truncated.accounts).toBe(false);
            expect((await searchCrm(ctx, 'скрит')).people).toEqual([]);
        }
    });

    it('shows a lead to its owner and to a sales manager, by its person or its company', async () => {
        const seller1 = await ctxOf(T1, user.seller1);
        const owner = await ctxOf(T1, user.owner);
        for (const ctx of [seller1, owner]) {
            const r = await searchCrm(ctx, 'георги');
            expect(r.leads).toEqual([
                { id: id.lead, title: 'Георги Петров', subtitle: 'Петров Консулт', status: 'NEW', basis: ['NAME'] },
            ]);
            expect((await searchCrm(ctx, 'консулт')).leads.map((h) => h.id)).toEqual([id.lead]);
        }
    });

    it('reads a pattern sign as the sign it is', async () => {
        const seller1 = await ctxOf(T1, user.seller1);
        // "Müller Logistik GmbH" and "ЕТ Петров" are there.
        for (const q of ['m_ller', 'm%r', 'петро_', '%%']) expect((await searchCrm(seller1, q)).accounts).toEqual([]);
    });

    it('needs two characters of name, and reads nothing for an empty query', async () => {
        const seller1 = await ctxOf(T1, user.seller1);
        const empty = { accounts: [], people: [], leads: [], deals: [], truncated: { accounts: false, people: false, leads: false, deals: false } };
        expect(await searchCrm(seller1, '')).toEqual({ query: '', ...empty });
        expect(await searchCrm(seller1, 'п')).toEqual({ query: 'п', ...empty });
    });
});

describe('deals', () => {
    it('finds a deal by its own title, in any case and with Latin accents folded', async () => {
        const seller2 = await ctxOf(T1, user.seller2);
        expect((await searchCrm(seller2, 'ГОДИШНА')).deals).toEqual([
            { id: id.deal, title: 'Годишна поддръжка', subtitle: 'ЕТ Петров', status: 'OPEN', basis: ['NAME'] },
        ]);
        expect((await searchCrm(seller2, 'cafe zurich')).deals.map((h) => h.id)).toEqual([id.dealLatin]);
        // Its account's name finds the account, not every deal there.
        expect((await searchCrm(seller2, 'петров')).deals).toEqual([]);
    });

    it("shows a deal at a private account to that account's owner alone", async () => {
        expect((await searchCrm(await ctxOf(T1, user.seller1), 'поддръжка')).deals.map((h) => h.id).sort()).toEqual([id.deal, id.dealPrivate].sort());
        for (const who of [user.seller2, user.owner]) {
            const r = await searchCrm(await ctxOf(T1, who), 'поддръжка', { perType: 1 });
            expect(r.deals.map((h) => h.id)).toEqual([id.deal]);
            // One more matches, and the caller may not know it.
            expect(r.truncated.deals).toBe(false);
        }
    });

    it("never finds another workspace's deal", async () => {
        const owner2 = await ctxOf(T2, user.owner2);
        expect((await searchCrm(owner2, 'поддръжка')).deals.map((h) => h.id)).toEqual([id.dealT2]);
        expect((await searchCrm(owner2, 'cafe')).deals).toEqual([]);
    });
});

describe("the command palette's answer", () => {
    it('is one list of links to the records, accounts first', async () => {
        const seller1 = await ctxOf(T1, user.seller1);
        const r = await quickSearchCrm(seller1, 'петров');
        expect(r.hits.map((h) => [h.type, h.id])).toEqual([
            ['account', id.petrovT1],
            ...(await searchCrm(seller1, 'петров')).people.map((p) => ['person', p.id]),
            ['lead', id.lead],
        ]);
        expect(r.hits.map((h) => h.href)).toEqual(
            r.hits.map((h) => `/t/${T1}/crm/${{ account: 'accounts', person: 'people', lead: 'leads' }[h.type]}/${h.id}`),
        );
        expect(r.meta).toEqual({});
        expect((await quickSearchCrm(seller1, 'годишна')).hits).toEqual([
            { type: 'deal', id: id.deal, title: 'Годишна поддръжка', subtitle: 'ЕТ Петров', href: `/t/${T1}/crm/deals?deal=${id.deal}`, matchedIn: 'NAME', snippet: null },
        ]);
    });

    it('carries no contact detail and no hash', async () => {
        const text = JSON.stringify(await quickSearchCrm(await ctxOf(T1, user.seller1), 'maria.petrova@example.test'));
        const stored = await prisma.crmPerson.findUniqueOrThrow({ where: { id: id.maria }, select: { emailHash: true } });
        expect(text).toContain(id.maria);
        expect(text).not.toContain('example.test');
        expect(text).not.toContain(stored.emailHash as string);
    });

    it('is not found where CRM is not held', async () => {
        await expect(quickSearchCrm(await ctxOf(T3, user.owner3), 'петров')).rejects.toMatchObject({ details: { reason: 'MODULE_NOT_GRANTED' } });
    });
});

describe('contact points', () => {
    it('matches an address by its hash, whole and case-blind, never by part of it', async () => {
        const seller2 = await ctxOf(T1, user.seller2);
        const r = await searchCrm(seller2, 'Maria.Petrova@Example.TEST');
        expect(r.people).toEqual([{ id: id.maria, title: 'Мария Петрова', subtitle: null, status: null, basis: ['EMAIL'] }]);
        expect((await searchCrm(seller2, 'maria.petrova@example')).people).toEqual([]);
        expect((await searchCrm(seller2, 'maria.petrova')).people).toEqual([]);
        // A private person's address finds nothing for anybody but its owner.
        expect((await searchCrm(seller2, 'hidden@example.test')).people).toEqual([]);
        expect((await searchCrm(await ctxOf(T1, user.seller1), 'hidden@example.test')).people.map((h) => h.id)).toEqual([
            id.hidden,
        ]);
    });

    it('returns no contact detail and no hash in a hit', async () => {
        const seller1 = await ctxOf(T1, user.seller1);
        const r: CrmSearchResult = await searchCrm(seller1, 'maria.petrova@example.test');
        const text = JSON.stringify(r.people);
        expect(text).not.toContain('example.test');
        const stored = await prisma.crmPerson.findUniqueOrThrow({ where: { id: id.maria }, select: { emailHash: true } });
        expect(text).not.toContain(stored.emailHash as string);
    });
});

describe('company numbers', () => {
    it('match exactly, however they are written, in the caller’s workspace only', async () => {
        const seller2 = await ctxOf(T1, user.seller2);
        for (const q of ['BG 201 999 888', '201999888', 'bg201-999-888']) {
            const r = await searchCrm(seller2, q);
            expect(r.accounts).toEqual([
                { id: id.petrovT1, title: 'ЕТ Петров', subtitle: null, status: 'PROSPECT', basis: ['COMPANY_NUMBER'] },
            ]);
        }
        const owner2 = await ctxOf(T2, user.owner2);
        expect((await searchCrm(owner2, '201999888')).accounts.map((h) => h.id)).toEqual([id.petrovT2]);
        // Part of a number is not the number.
        expect((await searchCrm(seller2, '2019998')).accounts).toEqual([]);
    });

    it('find a lead by the number it gave', async () => {
        const owner = await ctxOf(T1, user.owner);
        const r = await searchCrm(owner, 'BG201777666');
        expect(r.leads.map((h) => [h.id, h.basis])).toEqual([[id.lead, ['COMPANY_NUMBER']]]);
        expect((await searchCrm(await ctxOf(T1, user.seller2), 'BG201777666')).leads).toEqual([]);
    });
});

describe('limits', () => {
    it('says when a type had more hits than it returned', async () => {
        const seller1 = await ctxOf(T1, user.seller1);
        const cut = await searchCrm(seller1, 'trunc', { perType: 2 });
        expect(cut.accounts).toHaveLength(2);
        expect(cut.truncated).toEqual({ accounts: true, people: false, leads: false, deals: false });
        const whole = await searchCrm(seller1, 'trunc', { perType: 3 });
        expect(titles(whole.accounts)).toEqual(['Trunc Alpha', 'Trunc Beta', 'Trunc Gamma']);
        expect(whole.truncated.accounts).toBe(false);
        // Above the most it returns, it returns the most.
        expect((await searchCrm(seller1, 'trunc', { perType: 500 })).accounts).toHaveLength(3);
    });
});

describe('where CRM is not held', () => {
    it('is not found', async () => {
        const off = await ctxOf(T3, user.owner3);
        await expect(searchCrm(off, 'петров')).rejects.toMatchObject({ details: { reason: 'MODULE_NOT_GRANTED' } });
    });
});

describe('the CRM home counts only what the caller may open (P03.2b)', () => {
    it('counts a seller their own private account and lead, and no review queue', async () => {
        const seller1 = await getCrmOverview(await ctxOf(T1, user.seller1));
        // ЕТ Петров, Müller, the three Trunc accounts and their own private one.
        expect(seller1.accounts).toMatchObject({ PROSPECT: 6, CUSTOMER: 0, INACTIVE: 0, total: 6 });
        expect(seller1.leads).toEqual({ open: 1, mine: 1, unassigned: null });
    });

    it("never counts another seller's private account or lead", async () => {
        const seller2 = await getCrmOverview(await ctxOf(T1, user.seller2));
        expect(seller2.accounts.total).toBe(5);
        expect(seller2.leads).toEqual({ open: 0, mine: 0, unassigned: null });
    });

    it("counts a sales manager every lead and the review queue, but not a seller's private account", async () => {
        const owner = await getCrmOverview(await ctxOf(T1, user.owner));
        expect(owner.accounts.total).toBe(5);
        expect(owner.leads).toEqual({ open: 1, mine: 0, unassigned: 0 });
    });

    it('is not found where CRM is not held', async () => {
        await expect(getCrmOverview(await ctxOf(T3, user.owner3))).rejects.toMatchObject({
            details: { reason: 'MODULE_NOT_GRANTED' },
        });
    });
});

describe('the open-lead list (P03.2b)', () => {
    it('lists the new and qualified leads the caller may see, and nothing closed', async () => {
        const owner = await ctxOf(T1, user.owner);
        expect((await listCrmLeads(owner, { status: 'OPEN' })).items.map((l) => l.id)).toEqual([id.lead]);
        expect((await listCrmLeads(owner, { status: 'CONVERTED' })).items).toEqual([]);
        expect((await listCrmLeads(owner, { status: 'DISQUALIFIED' })).items).toEqual([]);
        const seller2 = await ctxOf(T1, user.seller2);
        expect((await listCrmLeads(seller2, { status: 'OPEN' })).items).toEqual([]);
    });
});

// Last: it adds accounts that the counts above must not see.
describe("the palette's way to more", () => {
    it('links to the search page only when a type holds more than it shows', async () => {
        const seller1 = await ctxOf(T1, user.seller1);
        expect((await quickSearchCrm(seller1, 'trunc')).meta).toEqual({});
        for (const name of ['Trunc Delta', 'Trunc Epsilon', 'Trunc & Zeta']) await createCrmAccount(seller1, { name });
        const cut = await quickSearchCrm(seller1, 'trunc');
        expect(cut.hits).toHaveLength(5);
        expect(cut.meta).toEqual({ moreHref: `/t/${T1}/crm/search?q=trunc` });
        // What was typed is carried as a value, never as part of the address.
        for (const n of [1, 2, 3, 4, 5]) await createCrmAccount(seller1, { name: `Trunc & Zeta ${n}` });
        expect((await quickSearchCrm(seller1, ' trunc & zeta ')).meta).toEqual({ moreHref: `/t/${T1}/crm/search?q=trunc%20%26%20zeta` });
    });
});
