/**
 * Infleqt Audit 1H — Phase 1 hardening, against the real database.
 *
 * Two audit firms, two clients each, and an Inflect Compliance organization:
 *
 *   - one firm never reads another's clients: not its console, not its
 *     workspaces, not its teams, not its records;
 *   - a staff auditor reads only the clients they are assigned to;
 *   - the last-owner rules hold, for the firm and for every client;
 *   - a partner who opened clients leaves the firm without them (decision 41):
 *     the person removing them takes each client they were the only Owner of,
 *     and nobody else can be made to — a partner cannot remove themselves
 *     while they own clients. An Inflect Compliance organization behaves as
 *     before.
 */
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import {
    deleteAuditRowsForTenants,
    deleteAuditRowsForUsers,
    deleteOrgAuditRowsForOrganizations,
} from '../helpers/audit-cleanup';
import { getOrgServerContext } from '@/lib/server/org-context.server';
import { getTenantServerContext } from '@/lib/server/tenant-context.server';
import { createTenantUnderOrg, listFirmClients } from '@/app-layer/usecases/org-tenants';
import { assignStaffToClient, listClientTeam, unassignStaffFromClient } from '@/app-layer/usecases/firm-client-team';
import { changeOrgMemberRole, removeOrgMember } from '@/app-layer/usecases/org-members';
import { removeTenantMember, updateTenantMemberRole } from '@/app-layer/usecases/tenant-admin';
import {
    copyEvidenceRequestsForward,
    createEvidenceRequest,
    listEvidenceRequests,
} from '@/app-layer/usecases/audit-evidence-requests';
import type { OrgContext, RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const FIRM_A = `iso-a-${SUITE}`;
const FIRM_B = `iso-b-${SUITE}`;
const COMP = `iso-c-${SUITE}`;
const U = {
    aPartner: `iso-ap-${SUITE}`,
    aManager: `iso-am-${SUITE}`,
    aStaff: `iso-as-${SUITE}`,
    aStaff2: `iso-as2-${SUITE}`,
    bPartner: `iso-bp-${SUITE}`,
    bPartner2: `iso-bp2-${SUITE}`,
    bStaff: `iso-bs-${SUITE}`,
    cOwner: `iso-co-${SUITE}`,
    cOwner2: `iso-co2-${SUITE}`,
};
const orgIds: Record<string, string> = {};
const clients: Record<string, { id: string; slug: string }> = {};
const createdTenants: string[] = [];

async function orgCtx(orgSlug: string, userId: string): Promise<OrgContext> {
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

/** The workspace gate every page and API request passes, read from the database. */
function workspace(client: string, userId: string) {
    return getTenantServerContext({
        tenantSlug: clients[client].slug,
        userId,
        ssoTenantId: null,
        signInMethod: null,
        entraGateDeniedTenantIds: null,
        mfa: {},
        pathname: null,
    });
}

async function tenantCtx(client: string, userId: string): Promise<RequestContext> {
    const server = await workspace(client, userId);
    return makeRequestContext(server.role, {
        tenantId: server.tenant.id,
        tenantSlug: server.tenant.slug,
        userId,
        appPermissions: server.appPermissions,
    });
}

function membership(client: string, userId: string) {
    return prisma.tenantMembership.findUnique({
        where: { tenantId_userId: { tenantId: clients[client].id, userId } },
        select: { id: true, role: true, status: true, provisionedByOrgId: true },
    });
}

async function open(orgSlug: string, creator: string, name: string) {
    const ctx = await orgCtx(orgSlug, creator);
    const slug = `iso-${name}-${SUITE}`;
    const { tenant } = await createTenantUnderOrg(ctx, { name: `Client ${name}`, slug });
    clients[name] = { id: tenant.id, slug };
    createdTenants.push(tenant.id);
}

beforeAll(async () => {
    orgIds.a = (await prisma.organization.create({ data: { name: FIRM_A, slug: FIRM_A, productEdition: 'AUDIT' } })).id;
    orgIds.b = (await prisma.organization.create({ data: { name: FIRM_B, slug: FIRM_B, productEdition: 'AUDIT' } })).id;
    orgIds.c = (await prisma.organization.create({ data: { name: COMP, slug: COMP } })).id;
    for (const id of Object.values(U)) {
        await prisma.user.create({ data: { id, email: `${id}@example.test`, emailHash: `h-${id}`, name: id } });
    }
    await prisma.orgMembership.createMany({
        data: [
            { organizationId: orgIds.a, userId: U.aPartner, role: 'ORG_OWNER' },
            { organizationId: orgIds.a, userId: U.aManager, role: 'ORG_ADMIN' },
            { organizationId: orgIds.a, userId: U.aStaff, role: 'ORG_READER' },
            { organizationId: orgIds.a, userId: U.aStaff2, role: 'ORG_READER' },
            { organizationId: orgIds.b, userId: U.bPartner, role: 'ORG_OWNER' },
            { organizationId: orgIds.b, userId: U.bPartner2, role: 'ORG_OWNER' },
            { organizationId: orgIds.b, userId: U.bStaff, role: 'ORG_READER' },
            { organizationId: orgIds.c, userId: U.cOwner, role: 'ORG_OWNER' },
            { organizationId: orgIds.c, userId: U.cOwner2, role: 'ORG_OWNER' },
        ],
    });
    // Each firm's partner opens two clients; the firm's other partners and
    // managers reach them through the organization as Managers.
    await open(FIRM_A, U.aPartner, 'a1');
    await open(FIRM_A, U.aPartner, 'a2');
    await open(FIRM_B, U.bPartner, 'b1');
    await open(FIRM_B, U.bPartner, 'b2');
    await open(COMP, U.cOwner, 'c1');
    await assignStaffToClient(await orgCtx(FIRM_A, U.aPartner), clients.a1.id, U.aStaff);
    await assignStaffToClient(await orgCtx(FIRM_B, U.bPartner), clients.b1.id, U.bStaff);
});

afterAll(async () => {
    await prisma.audit.deleteMany({ where: { tenantId: { in: createdTenants } } });
    await prisma.auditEvidenceRequestSequence.deleteMany({ where: { tenantId: { in: createdTenants } } });
    await deleteAuditRowsForTenants(prisma, createdTenants);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, createdTenants);
    });
    await prisma.tenantOnboarding.deleteMany({ where: { tenantId: { in: createdTenants } } });
    await prisma.tenant.deleteMany({ where: { id: { in: createdTenants } } });
    await prisma.orgDashboardWidget.deleteMany({ where: { organizationId: { in: Object.values(orgIds) } } });
    await deleteOrgAuditRowsForOrganizations(prisma, Object.values(orgIds));
    // The organizations, not their memberships: the trigger lets the cascade through.
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgIds) } } });
    await deleteAuditRowsForUsers(prisma, Object.values(U));
    await prisma.user.deleteMany({ where: { id: { in: Object.values(U) } } });
    await prisma.$disconnect();
});

const ids = (list: { rows: ReadonlyArray<{ tenantId: string }> }) => list.rows.map((r) => r.tenantId).sort();

describe('one firm never reads another firm’s clients', () => {
    it('cannot open the other firm’s console, and its Clients list holds only its own', async () => {
        await expect(orgCtx(FIRM_B, U.aPartner)).rejects.toBeDefined();
        await expect(orgCtx(FIRM_B, U.aManager)).rejects.toBeDefined();
        await expect(orgCtx(FIRM_A, U.bPartner)).rejects.toBeDefined();
        expect(ids(await listFirmClients(await orgCtx(FIRM_A, U.aPartner)))).toEqual(
            [clients.a1.id, clients.a2.id].sort(),
        );
        expect(ids(await listFirmClients(await orgCtx(FIRM_B, U.bPartner)))).toEqual(
            [clients.b1.id, clients.b2.id].sort(),
        );
    });

    it('reaches its own clients’ workspaces and none of the other firm’s', async () => {
        expect((await workspace('a1', U.aPartner)).membershipRole).toBe('OWNER');
        expect((await workspace('a2', U.aManager)).membershipRole).toBe('ADMIN');
        expect((await workspace('b1', U.bPartner2)).membershipRole).toBe('ADMIN');
        for (const [client, user] of [
            ['b1', U.aPartner],
            ['b2', U.aPartner],
            ['b1', U.aManager],
            ['a1', U.bPartner],
            ['a2', U.bPartner2],
            ['c1', U.aPartner],
        ] as const) {
            await expect(workspace(client, user)).rejects.toBeDefined();
        }
    });

    it('cannot read, change or staff the other firm’s client teams', async () => {
        const a = await orgCtx(FIRM_A, U.aPartner);
        await expect(listClientTeam(a, clients.b1.id)).rejects.toMatchObject({ status: 404 });
        await expect(assignStaffToClient(a, clients.b2.id, U.aStaff2)).rejects.toMatchObject({ status: 404 });
        await expect(unassignStaffFromClient(a, clients.b1.id, U.bStaff)).rejects.toMatchObject({ status: 404 });
        // Another firm's staff is not this firm's to assign.
        await expect(assignStaffToClient(a, clients.a2.id, U.bStaff)).rejects.toBeDefined();
        expect(await membership('b2', U.aStaff2)).toBeNull();
        expect(await membership('a2', U.bStaff)).toBeNull();
        expect((await membership('b1', U.bStaff))?.role).toBe('AUDITOR');
    });

    it('a client’s records stay in that client: neither listed nor copied from another', async () => {
        const inA1 = await tenantCtx('a1', U.aPartner);
        const inA2 = await tenantCtx('a2', U.aPartner);
        const inB1 = await tenantCtx('b1', U.bPartner);
        const auditA1 = await prisma.audit.create({ data: { tenantId: clients.a1.id, title: 'FY2026', status: 'IN_PROGRESS' } });
        const auditA2 = await prisma.audit.create({ data: { tenantId: clients.a2.id, title: 'FY2025', status: 'IN_PROGRESS' } });
        const auditB1 = await prisma.audit.create({ data: { tenantId: clients.b1.id, title: 'FY2025', status: 'IN_PROGRESS' } });
        const a2Request = await createEvidenceRequest(inA2, { auditId: auditA2.id, title: 'Stock count sheets' });
        const b1Request = await createEvidenceRequest(inB1, { auditId: auditB1.id, title: 'Bank confirmations' });

        const { requests } = await listEvidenceRequests(inA1, {});
        expect(requests.map((r) => r.id)).not.toContain(a2Request.id);
        expect(requests.map((r) => r.id)).not.toContain(b1Request.id);
        // Copying forward from another client, of this firm or the other, finds nothing.
        for (const [fromAuditId, requestId] of [
            [auditA2.id, a2Request.id],
            [auditB1.id, b1Request.id],
        ]) {
            await expect(
                copyEvidenceRequestsForward(inA1, { fromAuditId, toAuditId: auditA1.id, requestIds: [requestId] }),
            ).rejects.toMatchObject({ status: 404 });
        }
        expect(await prisma.auditEvidenceRequest.count({ where: { auditId: auditA1.id } })).toBe(0);
    });
});

describe('a staff auditor reads only the clients they are on', () => {
    it('reaches the assigned client as an Auditor, and no other client of either firm', async () => {
        expect((await workspace('a1', U.aStaff)).membershipRole).toBe('AUDITOR');
        for (const client of ['a2', 'b1', 'b2']) await expect(workspace(client, U.aStaff)).rejects.toBeDefined();
        expect((await workspace('b1', U.bStaff)).membershipRole).toBe('AUDITOR');
        for (const client of ['a1', 'a2', 'b2']) await expect(workspace(client, U.bStaff)).rejects.toBeDefined();
        // Unassigned staff reach no client at all.
        for (const client of ['a1', 'a2', 'b1', 'b2']) await expect(workspace(client, U.aStaff2)).rejects.toBeDefined();
    });

    it('sees only the assigned client in the firm’s Clients list, and never the other firm', async () => {
        expect(ids(await listFirmClients(await orgCtx(FIRM_A, U.aStaff)))).toEqual([clients.a1.id]);
        expect(ids(await listFirmClients(await orgCtx(FIRM_A, U.aStaff2)))).toEqual([]);
        await expect(orgCtx(FIRM_B, U.aStaff)).rejects.toBeDefined();
    });

    it('loses the client the moment they are taken off it', async () => {
        const a = await orgCtx(FIRM_A, U.aPartner);
        await assignStaffToClient(a, clients.a2.id, U.aStaff2);
        expect((await workspace('a2', U.aStaff2)).membershipRole).toBe('AUDITOR');
        await unassignStaffFromClient(a, clients.a2.id, U.aStaff2);
        await expect(workspace('a2', U.aStaff2)).rejects.toBeDefined();
    });
});

describe('the last-owner rules hold', () => {
    it('the firm keeps an owner', async () => {
        const a = await orgCtx(FIRM_A, U.aPartner);
        await expect(removeOrgMember(a, { userId: U.aPartner })).rejects.toMatchObject({ status: 409 });
        await expect(changeOrgMemberRole(a, { userId: U.aPartner, role: 'ORG_ADMIN' })).rejects.toMatchObject({
            status: 409,
        });
        expect(
            await prisma.orgMembership.count({ where: { organizationId: orgIds.a, role: 'ORG_OWNER' } }),
        ).toBe(1);
    });

    it('a client keeps its Owner, in the usecase and in the database', async () => {
        const inA1 = await tenantCtx('a1', U.aPartner);
        const owner = (await membership('a1', U.aPartner))!;
        await expect(updateTenantMemberRole(inA1, { membershipId: owner.id, role: 'ADMIN' })).rejects.toBeDefined();
        await expect(removeTenantMember(inA1, { membershipId: owner.id })).rejects.toBeDefined();
        await expect(
            prisma.tenantMembership.update({ where: { id: owner.id }, data: { role: 'ADMIN' } }),
        ).rejects.toBeDefined();
        expect((await membership('a1', U.aPartner))?.role).toBe('OWNER');
    });

    it('taking staff off or letting them go never touches a client’s Owner', async () => {
        const a = await orgCtx(FIRM_A, U.aPartner);
        await assignStaffToClient(a, clients.a2.id, U.aStaff2);
        await removeOrgMember(a, { userId: U.aStaff2 });
        expect(await membership('a2', U.aStaff2)).toBeNull();
        expect((await membership('a2', U.aPartner))?.role).toBe('OWNER');
    });
});

describe('a partner who opened clients leaves without them (decision 41)', () => {
    it('cannot remove themselves while they own clients, and nothing changes', async () => {
        await open(FIRM_A, U.aManager, 'a3');
        const self = await orgCtx(FIRM_A, U.aManager);
        await expect(removeOrgMember(self, { userId: U.aManager })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'CLIENT_OWNERSHIP_NEEDS_HANDOVER' },
        });
        expect((await membership('a3', U.aManager))?.role).toBe('OWNER');
        expect(await prisma.orgMembership.count({ where: { organizationId: orgIds.a, userId: U.aManager } })).toBe(1);
    });

    it('refuses a remover whose membership carries a custom role, and changes nothing', async () => {
        const role = await prisma.tenantCustomRole.create({
            data: { tenantId: clients.b2.id, name: `Lead ${SUITE}`, baseRole: 'ADMIN', permissionsJson: {} },
        });
        const remover = (await membership('b2', U.bPartner2))!;
        await prisma.tenantMembership.update({ where: { id: remover.id }, data: { customRoleId: role.id } });
        const b = await orgCtx(FIRM_B, U.bPartner2);
        await expect(removeOrgMember(b, { userId: U.bPartner })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'BUILT_IN_SCOPE_ROLE_CARRIES_NO_CUSTOM_ROLE' },
        });
        // The whole removal rolled back: the leaver is still in the firm and owns both clients.
        expect(await prisma.orgMembership.count({ where: { organizationId: orgIds.b, userId: U.bPartner } })).toBe(1);
        for (const client of ['b1', 'b2']) expect((await membership(client, U.bPartner))?.role).toBe('OWNER');
        expect((await membership('b1', U.bPartner2))?.role).toBe('ADMIN');
        await prisma.tenantMembership.update({ where: { id: remover.id }, data: { customRoleId: null } });
        await prisma.tenantCustomRole.delete({ where: { id: role.id } });
    });

    it('the remover takes each client the leaver was the only Owner of, and the leaver keeps none', async () => {
        const b = await orgCtx(FIRM_B, U.bPartner2);
        const result = await removeOrgMember(b, { userId: U.bPartner });
        expect(result.handedOver?.map((h) => [h.tenantId, h.promoted]).sort()).toEqual(
            [
                [clients.b1.id, true],
                [clients.b2.id, true],
            ].sort(),
        );
        for (const client of ['b1', 'b2']) {
            expect(await membership(client, U.bPartner)).toBeNull();
            await expect(workspace(client, U.bPartner)).rejects.toBeDefined();
            // The new owner's row is no longer the firm's fan-out, so it outlives their own role.
            expect(await membership(client, U.bPartner2)).toMatchObject({ role: 'OWNER', provisionedByOrgId: null, status: 'ACTIVE' });
        }
        // The staff on the client are untouched.
        expect((await membership('b1', U.bStaff))?.role).toBe('AUDITOR');

        const rows = await prisma.auditLog.findMany({
            where: { tenantId: { in: [clients.b1.id, clients.b2.id] }, action: 'FIRM_CLIENT_OWNERSHIP_HANDED_OVER' },
            select: { tenantId: true, detailsJson: true },
        });
        expect(rows).toHaveLength(2);
        for (const r of rows) {
            expect(r.detailsJson).toMatchObject({ targetUserId: U.bPartner, newOwnerUserId: U.bPartner2 });
        }
    });

    it('a manager who opened a client is removed by a partner, who takes it', async () => {
        const a = await orgCtx(FIRM_A, U.aPartner);
        const result = await removeOrgMember(a, { userId: U.aManager });
        expect(result.handedOver).toEqual([{ tenantId: clients.a3.id, promoted: true }]);
        for (const client of ['a1', 'a2', 'a3']) expect(await membership(client, U.aManager)).toBeNull();
        expect((await membership('a3', U.aPartner))?.role).toBe('OWNER');
    });

    it('in Inflect Compliance a leaving owner keeps the workspaces they opened, as before', async () => {
        const c = await orgCtx(COMP, U.cOwner2);
        const result = await removeOrgMember(c, { userId: U.cOwner });
        expect(result.handedOver).toBeUndefined();
        expect((await membership('c1', U.cOwner))?.role).toBe('OWNER');
    });

    it('every client still has an active Owner', async () => {
        for (const client of Object.keys(clients)) {
            expect(
                await prisma.tenantMembership.count({
                    where: { tenantId: clients[client].id, role: 'OWNER', status: 'ACTIVE' },
                }),
            ).toBeGreaterThanOrEqual(1);
        }
    });
});
