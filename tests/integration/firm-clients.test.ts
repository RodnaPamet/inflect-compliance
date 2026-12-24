/**
 * Infleqt Audit 1a — an audit firm opens clients, against the real database.
 *
 * - The server reads the firm's edition with the organization, and an audit
 *   firm's admin may create a workspace (`canCreateTenants`); in an Inflect
 *   Compliance organization creating stays the owner's.
 * - A new client carries the financial year end the form gave, through the
 *   year-end rule (both or neither, a day every year has), and no framework.
 * - The firm's Clients page lists its clients, newest first, with year ends.
 */
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { getOrgServerContext } from '@/lib/server/org-context.server';
import { createTenantUnderOrg, listFirmClients } from '@/app-layer/usecases/org-tenants';
import type { OrgContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const FIRM = `fc-firm-${SUITE}`;
const COMP = `fc-comp-${SUITE}`;
const USERS = { firmAdmin: `fc-fa-${SUITE}`, firmOwner: `fc-fo-${SUITE}`, compAdmin: `fc-ca-${SUITE}` };
const orgIds: Record<string, string> = {};
const createdTenants: string[] = [];

async function ctxFor(orgSlug: string, userId: string): Promise<OrgContext> {
    const server = await getOrgServerContext({ orgSlug, userId, ssoTenantId: null, mfa: {} });
    return {
        requestId: `req-${SUITE}`,
        userId,
        organizationId: server.organization.id,
        orgSlug: server.organization.slug,
        orgRole: server.role,
        permissions: server.permissions,
        edition: server.edition,
    };
}

beforeAll(async () => {
    orgIds.firm = (await prisma.organization.create({ data: { name: FIRM, slug: FIRM, productEdition: 'AUDIT' } })).id;
    orgIds.comp = (await prisma.organization.create({ data: { name: COMP, slug: COMP } })).id;
    for (const id of Object.values(USERS)) {
        await prisma.user.create({ data: { id, email: `${id}@example.test`, emailHash: `h-${id}`, name: id } });
    }
    await prisma.orgMembership.createMany({
        data: [
            { organizationId: orgIds.firm, userId: USERS.firmOwner, role: 'ORG_OWNER' },
            { organizationId: orgIds.firm, userId: USERS.firmAdmin, role: 'ORG_ADMIN' },
            { organizationId: orgIds.comp, userId: USERS.compAdmin, role: 'ORG_ADMIN' },
        ],
    });
});

afterAll(async () => {
    await deleteAuditRowsForTenants(prisma, createdTenants);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, createdTenants);
    });
    await prisma.tenantOnboarding.deleteMany({ where: { tenantId: { in: createdTenants } } });
    await prisma.tenant.deleteMany({ where: { id: { in: createdTenants } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgIds) } } });
    await prisma.user.deleteMany({ where: { id: { in: Object.values(USERS) } } });
    await prisma.$disconnect();
});

describe('the firm, as the server reads it', () => {
    it('carries the edition, and lets an audit firm’s admin create but not remove', async () => {
        const admin = await ctxFor(FIRM, USERS.firmAdmin);
        expect(admin.edition).toBe('AUDIT');
        expect(admin.permissions).toMatchObject({ canCreateTenants: true, canManageTenants: false });
        const compAdmin = await ctxFor(COMP, USERS.compAdmin);
        expect(compAdmin.edition).toBe('COMPLIANCE');
        expect(compAdmin.permissions).toMatchObject({ canCreateTenants: false, canManageTenants: false });
    });
});

describe('opening a client', () => {
    it('an audit firm’s admin opens one with its year end, and becomes its owner', async () => {
        const ctx = await ctxFor(FIRM, USERS.firmAdmin);
        const { tenant } = await createTenantUnderOrg(ctx, {
            name: 'Client One',
            slug: `fc-one-${SUITE}`,
            financialYearEnd: { month: 3, day: 31 },
        });
        createdTenants.push(tenant.id);
        const row = await prisma.tenant.findUniqueOrThrow({
            where: { id: tenant.id },
            select: { organizationId: true, financialYearEndMonth: true, financialYearEndDay: true },
        });
        expect(row).toEqual({ organizationId: orgIds.firm, financialYearEndMonth: 3, financialYearEndDay: 31 });
        const membership = await prisma.tenantMembership.findFirstOrThrow({
            where: { tenantId: tenant.id, userId: USERS.firmAdmin },
            select: { role: true },
        });
        expect(membership.role).toBe('OWNER');
    });

    it('opens one without a year end, which stays unset', async () => {
        const ctx = await ctxFor(FIRM, USERS.firmOwner);
        const { tenant } = await createTenantUnderOrg(ctx, { name: 'Client Two', slug: `fc-two-${SUITE}` });
        createdTenants.push(tenant.id);
        const row = await prisma.tenant.findUniqueOrThrow({
            where: { id: tenant.id },
            select: { financialYearEndMonth: true, financialYearEndDay: true },
        });
        expect(row).toEqual({ financialYearEndMonth: null, financialYearEndDay: null });
    });

    it('refuses a year end that is half given or not a day every year has, and creates nothing', async () => {
        const ctx = await ctxFor(FIRM, USERS.firmAdmin);
        for (const financialYearEnd of [{ month: 2, day: 29 }, { month: 4, day: null }]) {
            const slug = `fc-bad-${SUITE}-${financialYearEnd.day ?? 'x'}`;
            await expect(
                createTenantUnderOrg(ctx, { name: 'Bad', slug, financialYearEnd: financialYearEnd as never }),
            ).rejects.toThrow();
            expect(await prisma.tenant.count({ where: { slug } })).toBe(0);
        }
    });

    it('in an Inflect Compliance organization an admin still cannot create, as before', async () => {
        const ctx = await ctxFor(COMP, USERS.compAdmin);
        const slug = `fc-comp-t-${SUITE}`;
        await expect(createTenantUnderOrg(ctx, { name: 'Nope', slug })).rejects.toThrow(/permission to create workspaces/);
        expect(await prisma.tenant.count({ where: { slug } })).toBe(0);
    });
});

describe('the Clients page', () => {
    it('lists the firm’s clients newest first, with their year ends, and nobody else’s', async () => {
        const ctx = await ctxFor(FIRM, USERS.firmAdmin);
        const list = await listFirmClients(ctx);
        expect(list.truncated).toBe(false);
        expect(list.rows.map((r) => r.name)).toEqual(['Client Two', 'Client One']);
        expect(list.rows.map((r) => r.financialYearEnd)).toEqual([null, { month: 3, day: 31 }]);
        const other = await listFirmClients(await ctxFor(COMP, USERS.compAdmin));
        expect(other.rows).toEqual([]);
    });
});
