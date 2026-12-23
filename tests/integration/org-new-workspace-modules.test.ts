/**
 * A new workspace's modules (Inflect Business P12.3b), against the real
 * database: the organization admin's choice among the organization's granted
 * modules is written as the per-workspace opt-out in the creating
 * transaction, a module the organization does not hold refuses the whole
 * creation, an organization that uses modules on their own may create a
 * workspace with none, every switch-off is on the organization's trail, and
 * the review returned after the commit says what the creator holds of each
 * module: in full, waiting for a seat, not yet, or switched off.
 */
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import {
    deleteAuditRowsForTenants,
    deleteAuditRowsForUsers,
    deleteOrgAuditRowsForOrganizations,
} from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantUnderOrg } from '@/app-layer/usecases/org-tenants';
import { MODULE_NOT_GRANTED_TO_ORGANIZATION } from '@/app-layer/usecases/org-module-grants';
import { recordModuleBillingEvent } from '@/app-layer/usecases/module-subscriptions';
import { readModuleAccess } from '@/lib/server/module-grants.server';
import { CreateOrgTenantInput } from '@/app-layer/schemas/organization.schemas';
import { getOrgPermissions } from '@/lib/permissions';
import type { OrgContext } from '@/app-layer/types';

let mockBillingMode: 'SAAS' | 'SELFHOSTED' = 'SELFHOSTED';
jest.mock('@/lib/billing/billing-mode', () => ({ getBillingMode: () => mockBillingMode }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
/** A legacy organization granted CRM and ERP. */
const ORG = `nwm-org-${SUITE}`;
/** An organization that uses modules on their own, granted CRM. */
const ONLY = `nwm-only-${SUITE}`;
/** A legacy organization granted CRM and ERP, read under SaaS billing. */
const SAAS = `nwm-saas-${SUITE}`;
const SLUGS = {
    chosen: `nwm-chosen-${SUITE}`,
    all: `nwm-all-${SUITE}`,
    refused: `nwm-refused-${SUITE}`,
    empty: `nwm-empty-${SUITE}`,
    seat: `nwm-seat-${SUITE}`,
};
const orgIds: Record<string, string> = {};
let ownerId = '';
const saved = {
    crm: process.env.MODULE_PREVIEW_CRM_TENANTS,
    erp: process.env.MODULE_PREVIEW_ERP_TENANTS,
    pm: process.env.MODULE_PREVIEW_PM_TENANTS,
};

const ctxOf = (org: string): OrgContext => ({
    requestId: `req-${SUITE}`,
    userId: ownerId,
    organizationId: orgIds[org],
    orgSlug: org,
    orgRole: 'ORG_OWNER',
    permissions: getOrgPermissions('ORG_OWNER'),
});
const workspaceOf = (slug: string) =>
    prisma.tenant.findUnique({ where: { slug }, select: { id: true, slug: true, organizationId: true } });
const optOutsOf = async (slug: string) => {
    const w = await workspaceOf(slug);
    const rows = await prisma.tenantModuleOptOut.findMany({ where: { tenantId: w?.id ?? '' }, orderBy: { module: 'asc' } });
    return rows.map((r) => r.module);
};
const createdIds = async () =>
    (await prisma.tenant.findMany({ where: { slug: { in: Object.values(SLUGS) } }, select: { id: true } })).map((t) => t.id);

beforeAll(async () => {
    const list = Object.values(SLUGS).join(',');
    process.env.MODULE_PREVIEW_CRM_TENANTS = list;
    process.env.MODULE_PREVIEW_ERP_TENANTS = list;
    process.env.MODULE_PREVIEW_PM_TENANTS = list;
    const email = `nwm-owner-${SUITE}@example.test`;
    ownerId = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: 'Owner' } })).id;
    for (const slug of [ORG, ONLY, SAAS]) {
        orgIds[slug] = (
            await prisma.organization.create({
                data: { name: slug, slug, ...(slug === ONLY ? { modulePolicy: 'EXPLICIT' as const } : {}) },
            })
        ).id;
        await prisma.orgMembership.create({ data: { organizationId: orgIds[slug], userId: ownerId, role: 'ORG_OWNER' } });
        for (const m of slug === ONLY ? (['CRM'] as const) : (['CRM', 'ERP'] as const)) {
            await prisma.organizationModuleGrant.create({ data: { organizationId: orgIds[slug], module: m } });
        }
    }
});

afterAll(async () => {
    for (const [key, value] of [
        ['MODULE_PREVIEW_CRM_TENANTS', saved.crm],
        ['MODULE_PREVIEW_ERP_TENANTS', saved.erp],
        ['MODULE_PREVIEW_PM_TENANTS', saved.pm],
    ] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
    const ids = await createdIds();
    await deleteAuditRowsForTenants(prisma, ids);
    await prisma.tenant.updateMany({ where: { id: { in: ids } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: ids } } });
    await prisma.tenantOnboarding.deleteMany({ where: { tenantId: { in: ids } } });
    await prisma.tenant.deleteMany({ where: { id: { in: ids } } });
    await deleteOrgAuditRowsForOrganizations(prisma, Object.values(orgIds));
    // The organization, not its memberships: the last-owner guard refuses those.
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgIds) } } });
    await deleteAuditRowsForUsers(prisma, [ownerId]);
    await prisma.user.deleteMany({ where: { id: ownerId } });
    await prisma.$disconnect();
});

beforeEach(() => {
    mockBillingMode = 'SELFHOSTED';
});

describe("a new workspace's modules", () => {
    it('keeps the chosen modules, switches the rest off in the creating transaction, and says so on the trail', async () => {
        const out = await createTenantUnderOrg(ctxOf(ORG), { name: 'Chosen', slug: SLUGS.chosen, modules: ['CRM'] });

        expect(await optOutsOf(SLUGS.chosen)).toEqual(['ERP']);
        const w = await workspaceOf(SLUGS.chosen);
        expect(await readModuleAccess(w!, { userId: ownerId })).toEqual({ full: ['CRM'], readOnly: [], unseated: [] });
        expect(out.access).toEqual({
            mode: 'LEGACY',
            creatorRole: 'OWNER',
            provisionedAdmins: 0,
            modules: [
                { module: 'CRM', access: 'FULL' },
                { module: 'ERP', access: 'SWITCHED_OFF' },
            ],
        });

        const trail = await prisma.orgAuditLog.findMany({
            where: {
                organizationId: orgIds[ORG],
                action: 'ORG_MODULE_WORKSPACE_OPTED_OUT',
                detailsJson: { path: ['tenantId'], equals: w!.id },
            },
        });
        expect(trail).toHaveLength(1);
        expect(trail[0]).toMatchObject({
            actorUserId: ownerId,
            detailsJson: { module: 'ERP', tenantId: w!.id, tenantSlug: SLUGS.chosen, atCreation: true },
        });
    });

    it('with no choice keeps every granted module, as a workspace always did, and writes no opt-out', async () => {
        const out = await createTenantUnderOrg(ctxOf(ORG), { name: 'All', slug: SLUGS.all });
        expect(await optOutsOf(SLUGS.all)).toEqual([]);
        expect(out.access?.modules).toEqual([
            { module: 'CRM', access: 'FULL' },
            { module: 'ERP', access: 'FULL' },
        ]);
    });

    it('refuses a module the organization does not hold, and creates nothing at all', async () => {
        await expect(
            createTenantUnderOrg(ctxOf(ORG), { name: 'Refused', slug: SLUGS.refused, modules: ['CRM', 'PM'] }),
        ).rejects.toMatchObject({
            status: 409,
            details: { reason: MODULE_NOT_GRANTED_TO_ORGANIZATION, modules: ['PM'] },
        });
        expect(await workspaceOf(SLUGS.refused)).toBeNull();
        expect(await prisma.tenantMembership.count({ where: { tenant: { slug: SLUGS.refused } } })).toBe(0);
    });

    it('lets an organization that uses modules on their own create a workspace with none', async () => {
        const out = await createTenantUnderOrg(ctxOf(ONLY), { name: 'Empty', slug: SLUGS.empty, modules: [] });
        expect(await optOutsOf(SLUGS.empty)).toEqual(['CRM']);
        const w = await workspaceOf(SLUGS.empty);
        expect(await readModuleAccess(w!)).toEqual({ full: [], readOnly: [] });
        expect(out.access).toEqual({
            mode: 'EXPLICIT',
            creatorRole: 'OWNER',
            provisionedAdmins: 0,
            modules: [{ module: 'CRM', access: 'SWITCHED_OFF' }],
        });
    });

    it('reviews a module bought by the seat as waiting for the creator’s seat, and one no plan covers as not yet', async () => {
        mockBillingMode = 'SAAS';
        expect(
            await recordModuleBillingEvent({
                organizationSlug: SAAS,
                provider: 'SANDBOX',
                providerEventId: `evt-${SUITE}-seats`,
                occurredAt: new Date(Date.now() - 60_000),
                offer: 'CRM',
                kind: 'ACTIVATED',
                seats: 1,
            }),
        ).toMatchObject({ outcome: 'APPLIED' });
        const out = await createTenantUnderOrg(ctxOf(SAAS), { name: 'Seat', slug: SLUGS.seat, modules: ['CRM', 'ERP'] });
        expect(out.access?.modules).toEqual([
            { module: 'CRM', access: 'NEEDS_SEAT' },
            { module: 'ERP', access: 'NOT_HELD' },
        ]);
    });
});

describe('the request schema', () => {
    it('takes a list of known modules, each once, and nothing else', () => {
        const base = { name: 'X', slug: 'x-ws' };
        expect(CreateOrgTenantInput.safeParse({ ...base, modules: ['CRM', 'ERP'] }).success).toBe(true);
        expect(CreateOrgTenantInput.safeParse({ ...base, modules: [] }).success).toBe(true);
        expect(CreateOrgTenantInput.safeParse(base).success).toBe(true);
        expect(CreateOrgTenantInput.safeParse({ ...base, modules: ['GRC'] }).success).toBe(false);
        expect(CreateOrgTenantInput.safeParse({ ...base, modules: ['CRM', 'CRM'] }).success).toBe(false);
    });
});
