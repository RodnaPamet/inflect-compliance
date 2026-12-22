/**
 * P13.1a — CRM's MIGRATION API (Inflect Business), against the real database
 * with row-level security live.
 *
 * Proves the contract `inflect-crm-migration/1`: every kind read page by page
 * reconciles with the summary the database counts by aggregate (counts, owners,
 * currency totals, timeline links); a private record of another seller is in
 * neither; another workspace's records never appear; a seller without
 * `crm.import`, and a workspace without CRM, are refused; and a single altered
 * figure is a named mismatch, never a quiet pass.
 */
import { createHash, randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmPerson } from '@/app-layer/usecases/crm/people';
import { createCrmLead } from '@/app-layer/usecases/crm/leads';
import { createCrmDeal } from '@/app-layer/usecases/crm/deals';
import { readCrmMigrationPage, readCrmMigrationSummary } from '@/app-layer/usecases/crm/migration';
import {
    CRM_MIGRATION_KINDS,
    compareCrmMigrationSummaries,
    summarizeCrmMigrationRows,
    type CrmMigrationKind,
} from '@/lib/crm/migration';
import { minorUnitDigits } from '@/lib/crm/money';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `crmm-a-${SUITE}`;
const ORG_B = `crmm-b-${SUITE}`;
const T1 = `crmm-t1-${SUITE}`;
const T2 = `crmm-t2-${SUITE}`;
/** Flagged, no grant: CRM is off. */
const T3 = `crmm-t3-${SUITE}`;
const TENANTS = [T1, T2, T3];
const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'owner' | 'seller1' | 'seller2' | 'owner2' | 'owner3', string> = {
    owner: '', seller1: '', seller2: '', owner2: '', owner3: '',
};
const id: Record<string, string> = {};

async function ctxOf(tenantId: string, userId: string): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId }, userId);
    return makeRequestContext(t.role, {
        requestId: randomUUID(), userId, tenantId: t.tenant.id, tenantSlug: t.tenant.slug, role: t.role,
        membershipRole: t.membership.role, permissions: t.permissions, appPermissions: t.appPermissions,
        heldModules: t.heldModules,
    });
}

const sha256Hex = (text: string) => createHash('sha256').update(text).digest('hex');

async function exportAll(ctx: RequestContext, take = 2): Promise<Record<CrmMigrationKind, Record<string, unknown>[]>> {
    const out = {} as Record<CrmMigrationKind, Record<string, unknown>[]>;
    for (const kind of CRM_MIGRATION_KINDS) {
        out[kind] = [];
        let cursor: string | null = null;
        for (let guard = 0; guard < 100; guard += 1) {
            const page = await readCrmMigrationPage(ctx, kind, cursor, take);
            expect(page.contract).toBe('inflect-crm-migration/1');
            out[kind].push(...page.rows);
            if (!page.nextCursor) break;
            cursor = page.nextCursor;
        }
    }
    return out;
}

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    for (const slug of [ORG_A, ORG_B, `${ORG_B}-c`]) {
        orgId[slug] = (await prisma.organization.create({ data: { name: slug, slug } })).id;
    }
    await prisma.organizationModuleGrant.createMany({
        data: [{ organizationId: orgId[ORG_A], module: 'CRM' }, { organizationId: orgId[ORG_B], module: 'CRM' }],
    });
    const orgOf: Record<string, string> = { [T1]: ORG_A, [T2]: ORG_B, [T3]: `${ORG_B}-c` };
    for (const t of TENANTS) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId[orgOf[t]] } });
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `crmm-${k}-${SUITE}@example.test`;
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
    const seller2 = await ctxOf(T1, user.seller2);
    id.team = (await createCrmAccount(seller1, { name: 'Мигра ООД' })).id;
    id.other = (await createCrmAccount(seller2, { name: 'Second Account Ltd' })).id;
    id.secret = (await createCrmAccount(seller1, { name: 'Скрита ЕООД', visibility: 'PRIVATE' })).id;
    id.person = (await createCrmPerson(seller1, { fullName: 'Анна Иванова', accountId: id.team })).id;
    id.hiddenPerson = (await createCrmPerson(seller1, { fullName: 'Private Person', visibility: 'PRIVATE' })).id;
    id.lead = (await createCrmLead(seller2, { companyName: 'Lead Co', personName: 'Lead Person' })).lead.id;
    await createCrmDeal(seller1, { accountId: id.team, title: 'EUR one', amount: '1200.50', currency: 'EUR' });
    await createCrmDeal(seller1, { accountId: id.team, title: 'EUR two', amount: '0.49', currency: 'EUR' });
    await createCrmDeal(seller2, { accountId: id.other, title: 'BGN one', amount: '999.99', currency: 'BGN' });
    await createCrmDeal(seller1, { accountId: id.secret, title: 'Private deal', amount: '5000', currency: 'EUR' });

    const owner2 = await ctxOf(T2, user.owner2);
    id.t2Account = (await createCrmAccount(owner2, { name: 'Other workspace' })).id;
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
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    const userIds = Object.values(user);
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describe('the export reconciles with the summary', () => {
    it('recomputes every figure from the pages and finds no difference', async () => {
        const owner = await ctxOf(T1, user.owner);
        const rows = await exportAll(owner);
        const summary = await readCrmMigrationSummary(owner);
        const recomputed = summarizeCrmMigrationRows(rows, minorUnitDigits, sha256Hex);
        expect(compareCrmMigrationSummaries(summary, recomputed)).toEqual([]);

        expect(summary.counts.accounts).toBe(2);
        expect(summary.counts.people).toBe(1);
        expect(summary.counts.leads).toBe(1);
        expect(summary.counts.deals).toBe(3);
        expect(summary.currencyTotals.deals).toEqual({ EUR: '1200.99', BGN: '999.99' });
        expect(summary.owners.accounts).toEqual({ [user.seller1]: 1, [user.seller2]: 1 });
        expect(summary.timeline.linkedTo.account).toBeGreaterThan(0);
        expect(summary.counts['timeline-links']).toBe(rows['timeline-links'].length);
    });

    it('carries no private record of another seller, and nothing of another workspace', async () => {
        const owner = await ctxOf(T1, user.owner);
        const rows = await exportAll(owner, 50);
        const ids = new Set(Object.values(rows).flat().map((r) => r.id as string));
        for (const hidden of [id.secret, id.hiddenPerson, id.t2Account]) expect(ids.has(hidden)).toBe(false);
        expect(rows.deals.map((d) => d.title)).not.toContain('Private deal');
        for (const t of rows['timeline-links']) {
            expect(Object.keys(t).sort()).toEqual(['accountId', 'actorUserId', 'createdAt', 'id', 'kind', 'leadId', 'personId']);
            expect([id.secret, id.hiddenPerson]).not.toContain(t.accountId ?? t.personId);
        }
    });

    it('names an altered figure as a mismatch', async () => {
        const owner = await ctxOf(T1, user.owner);
        const rows = await exportAll(owner, 50);
        const summary = await readCrmMigrationSummary(owner);
        const altered = { ...rows, deals: rows.deals.map((d, i) => (i === 0 ? { ...d, amount: '1.00' } : d)) };
        const diff = compareCrmMigrationSummaries(summary, summarizeCrmMigrationRows(altered, minorUnitDigits, sha256Hex));
        expect(diff.map((d) => d.path)).toEqual([expect.stringMatching(/^currencyTotals\.deals\./)]);
        const dropped = { ...rows, leads: [] };
        const lost = compareCrmMigrationSummaries(summary, summarizeCrmMigrationRows(dropped, minorUnitDigits, sha256Hex));
        expect(lost.map((d) => d.path)).toEqual(expect.arrayContaining(['counts.leads', `owners.leads.${user.seller2}`]));
    });
});

describe('who may read it', () => {
    it('refuses a seller without crm.import, and writes an AUTHZ_DENIED row', async () => {
        const seller1 = await ctxOf(T1, user.seller1);
        await expect(readCrmMigrationPage(seller1, 'accounts', null, 10)).rejects.toMatchObject({
            status: 403, details: { reason: 'CRM_IMPORT_REQUIRED' },
        });
        await expect(readCrmMigrationSummary(seller1)).rejects.toMatchObject({ status: 403 });
        const denied = await prisma.auditLog.count({ where: { tenantId: T1, userId: user.seller1, action: 'AUTHZ_DENIED' } });
        expect(denied).toBeGreaterThanOrEqual(2);
    });

    it('refuses a workspace that does not hold CRM', async () => {
        const owner3 = await ctxOf(T3, user.owner3);
        await expect(readCrmMigrationSummary(owner3)).rejects.toMatchObject({ status: 404 });
    });

    it('refuses an unknown kind and a page out of bounds', async () => {
        const owner = await ctxOf(T1, user.owner);
        await expect(readCrmMigrationPage(owner, 'mail', null, 10)).rejects.toMatchObject({
            details: { reason: 'CRM_MIGRATION_KIND_UNKNOWN' },
        });
        await expect(readCrmMigrationPage(owner, 'accounts', null, 501)).rejects.toMatchObject({
            details: { reason: 'CRM_MIGRATION_PAGE_SIZE' },
        });
    });

    it('audits each read by kind, never by value', async () => {
        const rowsRead = await prisma.auditLog.findMany({
            where: { tenantId: T1, userId: user.owner, action: 'CRM_MIGRATION_PAGE_READ' }, take: 5,
        });
        expect(rowsRead.length).toBeGreaterThan(0);
        expect(JSON.stringify(rowsRead.map((r) => r.detailsJson))).not.toMatch(/Мигра|Анна/);
    });
});
