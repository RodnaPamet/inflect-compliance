/**
 * Infleqt Audit 1b — a firm puts its staff on its clients, against the real
 * database.
 *
 * - A partner or manager (the firm's Owner or Admin) assigns a member of the
 *   firm's staff (ORG_READER) to a client: the staff member becomes an ACTIVE
 *   AUDITOR in the client's workspace, tagged with the firm. Assigning again
 *   changes nothing.
 * - Nobody but the firm's staff can be assigned, and a person the client's
 *   workspace already holds another way is refused, untouched.
 * - Taking a staff member off removes the membership at once; so do leaving
 *   the firm and promotion to its administrators (whose fan-out then reaches
 *   every client as ADMIN).
 * - A staff member sees only the clients they are on; a partner sees all.
 * - The surface is an audit firm's and a partner's: a Compliance organization
 *   and a staff member are refused.
 */
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import {
    deleteAuditRowsForTenants,
    deleteAuditRowsForUsers,
    deleteOrgAuditRowsForOrganizations,
} from '../helpers/audit-cleanup';
import { getOrgServerContext } from '@/lib/server/org-context.server';
import { createTenantUnderOrg, listFirmClients } from '@/app-layer/usecases/org-tenants';
import {
    assignStaffToClient,
    listClientTeam,
    unassignStaffFromClient,
} from '@/app-layer/usecases/firm-client-team';
import { changeOrgMemberRole, removeOrgMember } from '@/app-layer/usecases/org-members';
import { readErasureWorkspaces } from '@/app-layer/jobs/dsar-erasure-workspaces';
import type { OrgContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const FIRM = `ft-firm-${SUITE}`;
const COMP = `ft-comp-${SUITE}`;
const USERS = {
    partner: `ft-p-${SUITE}`,
    manager: `ft-m-${SUITE}`,
    alice: `ft-a-${SUITE}`,
    bob: `ft-b-${SUITE}`,
    carol: `ft-c-${SUITE}`,
    outsider: `ft-o-${SUITE}`,
    compAdmin: `ft-ca-${SUITE}`,
};
const orgIds: Record<string, string> = {};
const createdTenants: string[] = [];
const clients: Record<string, string> = {};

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

function membership(tenantId: string, userId: string) {
    return prisma.tenantMembership.findUnique({
        where: { tenantId_userId: { tenantId, userId } },
        select: { role: true, status: true, provisionedByOrgId: true },
    });
}

beforeAll(async () => {
    orgIds.firm = (await prisma.organization.create({ data: { name: FIRM, slug: FIRM, productEdition: 'AUDIT' } })).id;
    orgIds.comp = (await prisma.organization.create({ data: { name: COMP, slug: COMP } })).id;
    for (const id of Object.values(USERS)) {
        await prisma.user.create({ data: { id, email: `${id}@example.test`, emailHash: `h-${id}`, name: id } });
    }
    await prisma.orgMembership.createMany({
        data: [
            { organizationId: orgIds.firm, userId: USERS.partner, role: 'ORG_OWNER' },
            { organizationId: orgIds.firm, userId: USERS.manager, role: 'ORG_ADMIN' },
            { organizationId: orgIds.firm, userId: USERS.alice, role: 'ORG_READER' },
            { organizationId: orgIds.firm, userId: USERS.bob, role: 'ORG_READER' },
            { organizationId: orgIds.firm, userId: USERS.carol, role: 'ORG_READER' },
            { organizationId: orgIds.comp, userId: USERS.compAdmin, role: 'ORG_ADMIN' },
        ],
    });
    const partner = await ctxFor(FIRM, USERS.partner);
    for (const name of ['acme', 'globex']) {
        const { tenant } = await createTenantUnderOrg(partner, { name: `Client ${name}`, slug: `ft-${name}-${SUITE}` });
        createdTenants.push(tenant.id);
        clients[name] = tenant.id;
    }
    // Carol, one of the staff, already holds Acme as an EDITOR made in the workspace itself.
    await prisma.tenantMembership.create({
        data: { tenantId: clients.acme, userId: USERS.carol, role: 'EDITOR', status: 'ACTIVE' },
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
    await prisma.orgDashboardWidget.deleteMany({ where: { organizationId: { in: Object.values(orgIds) } } });
    await deleteOrgAuditRowsForOrganizations(prisma, Object.values(orgIds));
    // The organizations, not their memberships: the trigger lets the cascade through.
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgIds) } } });
    await deleteAuditRowsForUsers(prisma, Object.values(USERS));
    await prisma.user.deleteMany({ where: { id: { in: Object.values(USERS) } } });
    await prisma.$disconnect();
});

describe('assigning staff to a client', () => {
    it('a partner puts a staff member on a client as an Auditor, tagged with the firm, once', async () => {
        const partner = await ctxFor(FIRM, USERS.partner);
        expect(await assignStaffToClient(partner, clients.acme, USERS.alice)).toEqual({ assigned: true });
        expect(await membership(clients.acme, USERS.alice)).toEqual({
            role: 'AUDITOR',
            status: 'ACTIVE',
            provisionedByOrgId: orgIds.firm,
        });
        expect(await assignStaffToClient(partner, clients.acme, USERS.alice)).toEqual({ assigned: false });
        const audit = await prisma.auditLog.findFirst({
            where: { tenantId: clients.acme, action: 'FIRM_STAFF_ASSIGNED', entityId: USERS.alice },
            select: { userId: true },
        });
        expect(audit?.userId).toBe(USERS.partner);
    });

    it('a manager may assign too', async () => {
        const manager = await ctxFor(FIRM, USERS.manager);
        expect(await assignStaffToClient(manager, clients.globex, USERS.alice)).toEqual({ assigned: true });
        expect(await assignStaffToClient(manager, clients.acme, USERS.bob)).toEqual({ assigned: true });
    });

    it('refuses anybody who is not the firm’s staff, and writes nothing', async () => {
        const partner = await ctxFor(FIRM, USERS.partner);
        for (const userId of [USERS.outsider, USERS.manager]) {
            await expect(assignStaffToClient(partner, clients.globex, userId)).rejects.toThrow(/firm’s staff/);
        }
        expect(await membership(clients.globex, USERS.outsider)).toBeNull();
    });

    it('refuses a person the client’s workspace already holds another way, and leaves that membership alone', async () => {
        const partner = await ctxFor(FIRM, USERS.partner);
        await expect(assignStaffToClient(partner, clients.acme, USERS.carol)).rejects.toThrow(/already a member/);
        expect(await membership(clients.acme, USERS.carol)).toEqual({
            role: 'EDITOR',
            status: 'ACTIVE',
            provisionedByOrgId: null,
        });
    });

    it('refuses a client of another organization', async () => {
        const partner = await ctxFor(FIRM, USERS.partner);
        const compCtx = await ctxFor(COMP, USERS.compAdmin);
        expect(compCtx.edition).toBe('COMPLIANCE');
        // A Compliance organization is refused by the edition before anything
        // is read, for every verb (the legacy access baseline reads this).
        const notInEdition = { status: 403, details: { reason: 'NOT_IN_EDITION' } };
        await expect(assignStaffToClient(compCtx, clients.acme, USERS.alice)).rejects.toMatchObject(notInEdition);
        await expect(listClientTeam(compCtx, clients.acme)).rejects.toMatchObject(notInEdition);
        await expect(unassignStaffFromClient(compCtx, clients.acme, USERS.alice)).rejects.toMatchObject(notInEdition);
        // The partner's own firm, a workspace id that is not its client.
        await expect(assignStaffToClient(partner, `missing-${SUITE}`, USERS.alice)).rejects.toThrow(/not found/i);
    });

    it('a staff member cannot assign anybody', async () => {
        const alice = await ctxFor(FIRM, USERS.alice);
        expect(alice.permissions.canManageMembers).toBe(false);
        await expect(assignStaffToClient(alice, clients.globex, USERS.bob)).rejects.toThrow(/Owner or Admin/);
    });
});

describe('the team panel', () => {
    it('lists who is on the client and which staff could be, leaving the workspace’s own members out', async () => {
        const team = await listClientTeam(await ctxFor(FIRM, USERS.partner), clients.acme);
        expect(team.clientName).toBe('Client acme');
        expect(team.assigned.map((p) => p.userId)).toEqual([USERS.alice, USERS.bob]);
        // Carol holds Acme as an EDITOR made in the workspace: neither list.
        expect(team.available.map((p) => p.userId)).toEqual([]);
        const globex = await listClientTeam(await ctxFor(FIRM, USERS.partner), clients.globex);
        expect(globex.assigned.map((p) => p.userId)).toEqual([USERS.alice]);
        expect(globex.available.map((p) => p.userId).sort()).toEqual([USERS.bob, USERS.carol].sort());
    });
});

describe('what a staff member sees', () => {
    it('only the clients they are on; a partner sees every client', async () => {
        const bob = await listFirmClients(await ctxFor(FIRM, USERS.bob));
        expect(bob.rows.map((r) => r.tenantId)).toEqual([clients.acme]);
        const partner = await listFirmClients(await ctxFor(FIRM, USERS.partner));
        expect(partner.rows.map((r) => r.tenantId).sort()).toEqual([clients.acme, clients.globex].sort());
    });
});

describe('taking staff off', () => {
    it('removes the assignment at once, and only an assignment', async () => {
        const partner = await ctxFor(FIRM, USERS.partner);
        await unassignStaffFromClient(partner, clients.acme, USERS.bob);
        expect(await membership(clients.acme, USERS.bob)).toBeNull();
        await expect(unassignStaffFromClient(partner, clients.acme, USERS.bob)).rejects.toThrow(/not assigned/);
        // Carol's own membership is not an assignment the firm can take away.
        await expect(unassignStaffFromClient(partner, clients.acme, USERS.carol)).rejects.toThrow(/not assigned/);
        expect((await membership(clients.acme, USERS.carol))?.role).toBe('EDITOR');
    });

    it('leaving the firm releases every client assignment', async () => {
        const partner = await ctxFor(FIRM, USERS.partner);
        await assignStaffToClient(partner, clients.globex, USERS.bob);
        await removeOrgMember(partner, { userId: USERS.bob });
        expect(await membership(clients.globex, USERS.bob)).toBeNull();
    });

    it('an erasure finds both clients a staff member was on, and leaves nothing undecided', async () => {
        // The operator's command refuses while any membership row is undecided.
        const found = await readErasureWorkspaces(prisma, USERS.bob);
        expect(found.tenantIds).toEqual(expect.arrayContaining([clients.acme, clients.globex]));
        expect(found.undecided).toEqual([]);
    });

    it('promotion to the firm’s administrators replaces the assignments with the admin fan-out', async () => {
        const partner = await ctxFor(FIRM, USERS.partner);
        await changeOrgMemberRole(partner, { userId: USERS.alice, role: 'ORG_ADMIN' });
        for (const tenantId of [clients.acme, clients.globex]) {
            expect(await membership(tenantId, USERS.alice)).toMatchObject({ role: 'ADMIN', provisionedByOrgId: orgIds.firm });
        }
    });
});
