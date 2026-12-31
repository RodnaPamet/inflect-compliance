/**
 * Infleqt Audit 5H — nobody who left an audit firm, or became its staff,
 * keeps a client, against the real database.
 *
 * - Leaving takes every membership of the firm's clients, whatever its role
 *   and however the person came to it: assigned, given by the firm, opened,
 *   taken over, invited there, or made Owner by a transfer. A person who is
 *   not in the firm, and a Client's membership, are left alone.
 * - The firm's tag says a membership is the firm's, never the role: a role
 *   changed on the client's own Members page changes nothing about who the
 *   Team panel lists, or who it can take off.
 * - A partner or manager who becomes staff hands their clients over exactly
 *   as one who leaves does, with the same refusals and audit rows.
 * - Assigning, taking off, leaving and a role change of one person wait for
 *   each other, so an assignment never outlives the removal it overlapped.
 * - An Owner's row the firm writes carries no tag: the release before this
 *   one hands over only such a row, and may be running beside it or be
 *   rolled back to.
 * - A link to the firm itself, still open when its holder leaves, does not
 *   make them a member again.
 * - An Inflect Compliance organization behaves as before.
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
import { createTenantUnderOrg, deleteTenantUnderOrg } from '@/app-layer/usecases/org-tenants';
import { assignStaffToClient, listClientTeam, unassignStaffFromClient } from '@/app-layer/usecases/firm-client-team';
import { createOrgInviteToken, redeemOrgInvite } from '@/app-layer/usecases/org-invites';
import { addOrgMember, changeOrgMemberRole, removeOrgMember } from '@/app-layer/usecases/org-members';
import { updateTenantMemberRole } from '@/app-layer/usecases/tenant-admin';
import { createInviteToken, redeemInvite, redeemPendingInvitesByEmail } from '@/app-layer/usecases/tenant-invites';
import { transferTenantOwnership } from '@/app-layer/usecases/tenant-lifecycle';
import { lockTenantOwners } from '@/app-layer/usecases/tenant-owner-lock';
import { hashForLookup } from '@/lib/security/encryption';
import type { OrgContext, RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const RUN = randomUUID().slice(0, 8);
let seq = 0;
const orgIds: string[] = [];
const tenantIds: string[] = [];
const userIds: string[] = [];

type OrgRole = 'ORG_OWNER' | 'ORG_ADMIN' | 'ORG_READER';
interface Org {
    id: string;
    slug: string;
}
interface Client {
    id: string;
    slug: string;
}

async function makeOrg(productEdition: 'AUDIT' | 'COMPLIANCE'): Promise<Org> {
    const slug = `lv-org-${seq++}-${RUN}`;
    const { id } = await prisma.organization.create({ data: { name: slug, slug, productEdition } });
    orgIds.push(id);
    return { id, slug };
}

const emailOf = (userId: string) => `${userId}@example.test`;

async function outsider(): Promise<string> {
    const id = `lv-u-${seq++}-${RUN}`;
    await prisma.user.create({ data: { id, email: emailOf(id), emailHash: hashForLookup(emailOf(id)), name: id } });
    userIds.push(id);
    return id;
}

async function person(org: Org, role: OrgRole): Promise<string> {
    const id = await outsider();
    await prisma.orgMembership.create({ data: { organizationId: org.id, userId: id, role } });
    return id;
}

async function orgCtx(org: Org, userId: string): Promise<OrgContext> {
    const server = await getOrgServerContext({ orgSlug: org.slug, userId, ssoTenantId: null, mfa: {} });
    return {
        requestId: `req-${RUN}`,
        userId,
        organizationId: server.organization.id,
        orgSlug: server.organization.slug,
        orgRole: server.role,
        permissions: server.permissions,
        edition: server.edition,
    };
}

/** The workspace gate every page and API request passes, read from the database. */
function workspace(client: Client, userId: string) {
    return getTenantServerContext({
        tenantSlug: client.slug,
        userId,
        ssoTenantId: null,
        signInMethod: null,
        entraGateDeniedTenantIds: null,
        mfa: {},
        pathname: null,
    });
}

async function tenantCtx(client: Client, userId: string): Promise<RequestContext> {
    const server = await workspace(client, userId);
    return makeRequestContext(server.role, {
        tenantId: server.tenant.id,
        tenantSlug: server.tenant.slug,
        userId,
        appPermissions: server.appPermissions,
    });
}

async function open(org: Org, creator: string): Promise<Client> {
    const slug = `lv-c-${seq++}-${RUN}`;
    const { tenant } = await createTenantUnderOrg(await orgCtx(org, creator), { name: slug, slug });
    tenantIds.push(tenant.id);
    return { id: tenant.id, slug };
}

function membership(client: Client, userId: string) {
    return prisma.tenantMembership.findUnique({
        where: { tenantId_userId: { tenantId: client.id, userId } },
        select: { id: true, role: true, status: true, provisionedByOrgId: true },
    });
}

/** The client's Members page, used by one of its Owners. */
async function setClientRole(client: Client, by: string, userId: string, role: 'OWNER' | 'ADMIN') {
    const row = await membership(client, userId);
    await updateTenantMemberRole(await tenantCtx(client, by), { membershipId: row!.id, role });
}

/** Invited on the client's own Members page by one of its Owners: the link's token. */
async function invite(client: Client, by: string, userId: string, role: 'OWNER' | 'ADMIN' | 'AUDITOR') {
    const { url } = await createInviteToken(await tenantCtx(client, by), { email: emailOf(userId), role });
    return url.split('/').pop()!;
}

/** The same, and accepted. */
async function invited(client: Client, by: string, userId: string, role: 'OWNER' | 'ADMIN' | 'AUDITOR') {
    await redeemInvite({ token: await invite(client, by, userId, role), userId, userEmail: emailOf(userId) });
}

async function audited(client: Client, action: string, userId: string) {
    const row = await prisma.auditLog.findFirst({
        where: { tenantId: client.id, action, entityId: userId },
        orderBy: { createdAt: 'desc' },
        select: { detailsJson: true },
    });
    return row?.detailsJson as Record<string, unknown> | undefined;
}

const orgRole = async (org: Org, userId: string) =>
    (await prisma.orgMembership.findFirst({ where: { organizationId: org.id, userId }, select: { role: true } }))?.role ?? null;

/** A firm with a partner, a manager, a member of staff, and a client the partner opened. */
async function firm() {
    const org = await makeOrg('AUDIT');
    const partner = await person(org, 'ORG_OWNER');
    const manager = await person(org, 'ORG_ADMIN');
    const staff = await person(org, 'ORG_READER');
    const client = await open(org, partner);
    return { org, partner, manager, staff, client, ctx: await orgCtx(org, partner) };
}

afterAll(async () => {
    await deleteAuditRowsForTenants(prisma, tenantIds);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, tenantIds);
    });
    await prisma.tenantCustomRole.deleteMany({ where: { tenantId: { in: tenantIds } } });
    await prisma.tenantInvite.deleteMany({ where: { tenantId: { in: tenantIds } } });
    await prisma.tenantOnboarding.deleteMany({ where: { tenantId: { in: tenantIds } } });
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    await prisma.orgDashboardWidget.deleteMany({ where: { organizationId: { in: orgIds } } });
    await deleteOrgAuditRowsForOrganizations(prisma, orgIds);
    // The organizations, not their memberships: the trigger lets the cascade through.
    await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describe('leaving the firm, after the client changed the role', () => {
    it('staff made a Manager on the client lose it, and the client’s trail says what they held', async () => {
        const f = await firm();
        await assignStaffToClient(f.ctx, f.client.id, f.staff);
        await setClientRole(f.client, f.partner, f.staff, 'ADMIN');
        expect(await membership(f.client, f.staff)).toMatchObject({ role: 'ADMIN', provisionedByOrgId: f.org.id });

        await removeOrgMember(f.ctx, { userId: f.staff });

        expect(await membership(f.client, f.staff)).toBeNull();
        await expect(workspace(f.client, f.staff)).rejects.toBeDefined();
        expect(await audited(f.client, 'FIRM_STAFF_UNASSIGNED', f.staff)).toMatchObject({
            targetUserId: f.staff,
            role: 'ADMIN',
        });
    });

    it('a manager made a Partner of the client loses it, and its other Owner stays the Owner', async () => {
        const f = await firm();
        await setClientRole(f.client, f.partner, f.manager, 'OWNER');
        expect(await membership(f.client, f.manager)).toMatchObject({ role: 'OWNER', provisionedByOrgId: f.org.id });

        const result = await removeOrgMember(f.ctx, { userId: f.manager });

        expect(result.handedOver).toEqual([{ tenantId: f.client.id, promoted: false }]);
        expect(await membership(f.client, f.manager)).toBeNull();
        expect((await membership(f.client, f.partner))?.role).toBe('OWNER');
        expect(await audited(f.client, 'FIRM_CLIENT_OWNERSHIP_HANDED_OVER', f.manager)).toMatchObject({
            targetUserId: f.manager,
            newOwnerUserId: null,
        });
    });

    it('staff left as the client’s only Partner hand it to whoever removes them', async () => {
        const f = await firm();
        await assignStaffToClient(f.ctx, f.client.id, f.staff);
        await setClientRole(f.client, f.partner, f.staff, 'OWNER');
        await setClientRole(f.client, f.staff, f.partner, 'ADMIN');

        const result = await removeOrgMember(await orgCtx(f.org, f.manager), { userId: f.staff });

        expect(result.handedOver).toEqual([{ tenantId: f.client.id, promoted: true }]);
        expect(await membership(f.client, f.staff)).toBeNull();
        expect(await membership(f.client, f.manager)).toMatchObject({ role: 'OWNER', provisionedByOrgId: null });
    });
});

/** Both ways out of a firm's clients: leaving it, and becoming its staff. */
const WAYS_OUT = [
    ['leaving the firm', (ctx: OrgContext, userId: string) => removeOrgMember(ctx, { userId })],
    ['becoming staff', (ctx: OrgContext, userId: string) => changeOrgMemberRole(ctx, { userId, role: 'ORG_READER' })],
] as const;

describe.each(WAYS_OUT)('%s, however they came to the client', (_way, out) => {
    async function goneFrom(client: Client, userId: string) {
        expect(await membership(client, userId)).toBeNull();
        await expect(workspace(client, userId)).rejects.toBeDefined();
    }

    it('whoever opened a client and was made its Manager loses it', async () => {
        const f = await firm();
        const x = await open(f.org, f.manager);
        expect(await membership(x, f.manager)).toMatchObject({ role: 'OWNER', provisionedByOrgId: null });
        await setClientRole(x, f.manager, f.partner, 'OWNER');
        await setClientRole(x, f.partner, f.manager, 'ADMIN');

        await out(f.ctx, f.manager);

        await goneFrom(x, f.manager);
        expect((await membership(x, f.partner))?.role).toBe('OWNER');
        expect(await audited(x, 'FIRM_CLIENT_OWNERSHIP_HANDED_OVER', f.manager)).toBeUndefined();
    });

    it('whoever took a client over from a leaver and was made its Manager loses it', async () => {
        const f = await firm();
        const second = await person(f.org, 'ORG_ADMIN');
        const x = await open(f.org, second);
        await removeOrgMember(await orgCtx(f.org, f.manager), { userId: second });
        expect(await membership(x, f.manager)).toMatchObject({ role: 'OWNER', provisionedByOrgId: null });
        await setClientRole(x, f.manager, f.partner, 'OWNER');
        await setClientRole(x, f.partner, f.manager, 'ADMIN');

        await out(f.ctx, f.manager);
        await goneFrom(x, f.manager);
    });

    it('whoever passed the client’s ownership on by a transfer loses it', async () => {
        const f = await firm();
        const x = await open(f.org, f.manager);
        await transferTenantOwnership({
            tenantId: x.id,
            currentOwnerUserId: f.manager,
            newOwnerEmail: emailOf(f.partner),
        });
        expect((await membership(x, f.manager))?.role).toBe('ADMIN');

        await out(f.ctx, f.manager);
        await goneFrom(x, f.manager);
    });

    it('whoever the client itself invited, before they joined the firm, loses it', async () => {
        const f = await firm();
        const late = await outsider();
        await invited(f.client, f.partner, late, 'ADMIN');
        await prisma.orgMembership.create({ data: { organizationId: f.org.id, userId: late, role: 'ORG_ADMIN' } });
        // The client's own row, without the firm's tag.
        expect(await membership(f.client, late)).toMatchObject({ role: 'ADMIN', provisionedByOrgId: null });

        await out(f.ctx, late);

        await goneFrom(f.client, late);
        expect(await audited(f.client, 'FIRM_STAFF_UNASSIGNED', late)).toMatchObject({ targetUserId: late, role: 'ADMIN' });
    });

    it('an invitation they had not accepted no longer lets them back in', async () => {
        const f = await firm();
        const x = await open(f.org, f.partner);
        await prisma.tenantMembership.delete({ where: { id: (await membership(x, f.manager))!.id } });
        const token = await invite(x, f.partner, f.manager, 'ADMIN');

        await out(f.ctx, f.manager);

        expect(await redeemPendingInvitesByEmail({ userId: f.manager, userEmail: emailOf(f.manager) })).toEqual([]);
        await expect(
            redeemInvite({ token, userId: f.manager, userEmail: emailOf(f.manager) }),
        ).rejects.toMatchObject({ details: { reason: 'INVITE_REVOKED' } });
        await goneFrom(x, f.manager);
        const row = await prisma.auditLog.findFirstOrThrow({
            where: { tenantId: x.id, action: 'MEMBER_INVITE_REVOKED' },
            select: { userId: true, entity: true, detailsJson: true },
        });
        expect(row).toMatchObject({ userId: f.partner, entity: 'TenantInvite' });
        expect(JSON.stringify(row)).not.toContain('@');
    });

    it('takes nothing from people who are not in the firm, nor a Client’s membership', async () => {
        const f = await firm();
        const x = await open(f.org, f.partner);
        const invitee = await outsider();
        await invited(x, f.partner, invitee, 'AUDITOR');
        const pending = await outsider();
        const token = await invite(x, f.partner, pending, 'AUDITOR');
        await prisma.tenantMembership.update({
            where: { id: (await membership(x, f.manager))!.id },
            data: { role: 'CLIENT', clientLevel: 'MANAGER', provisionedByOrgId: null },
        });
        const asClient = await prisma.tenantInvite.create({
            data: {
                tenantId: f.client.id,
                email: emailOf(f.manager),
                role: 'CLIENT',
                clientLevel: 'MANAGER',
                tokenHash: randomUUID(),
                invitedById: f.partner,
                expiresAt: new Date(Date.now() + 86_400_000),
            },
        });

        await out(f.ctx, f.manager);

        expect((await membership(x, f.manager))?.role).toBe('CLIENT');
        expect(await prisma.tenantInvite.findUnique({ where: { id: asClient.id } })).toMatchObject({ revokedAt: null });
        expect(await membership(x, invitee)).toMatchObject({ role: 'AUDITOR', status: 'ACTIVE' });
        await redeemInvite({ token, userId: pending, userEmail: emailOf(pending) });
        expect((await membership(x, pending))?.role).toBe('AUDITOR');
    });
});

describe('an open invitation to the firm itself', () => {
    /** Invited by link, then added directly, so the link is still open. */
    async function invitedThenAdded(org: Org, by: string) {
        const ctx = await orgCtx(org, by);
        const userId = await outsider();
        const { url, invite: row } = await createOrgInviteToken(ctx, { email: emailOf(userId), role: 'ORG_ADMIN' });
        await addOrgMember(ctx, { userEmail: emailOf(userId), role: 'ORG_ADMIN' });
        const redeem = () =>
            redeemOrgInvite({ token: url.split('/').pop()!, userId, userEmail: emailOf(userId) });
        return { ctx, userId, inviteId: row.id, redeem };
    }

    it('stops working when the person leaves, and the firm’s trail says so', async () => {
        const f = await firm();
        const late = await invitedThenAdded(f.org, f.partner);
        const other = await createOrgInviteToken(f.ctx, { email: emailOf(await outsider()), role: 'ORG_READER' });
        expect((await membership(f.client, late.userId))?.role).toBe('ADMIN');

        await removeOrgMember(late.ctx, { userId: late.userId });

        await expect(late.redeem()).rejects.toMatchObject({ details: { reason: 'INVITE_REVOKED' } });
        expect(await orgRole(f.org, late.userId)).toBeNull();
        expect(await membership(f.client, late.userId)).toBeNull();
        const row = await prisma.orgAuditLog.findFirstOrThrow({
            where: { organizationId: f.org.id, action: 'ORG_INVITE_REVOKED' },
            select: { actorUserId: true, targetUserId: true, detailsJson: true },
        });
        expect(row).toMatchObject({
            actorUserId: f.partner,
            targetUserId: late.userId,
            detailsJson: { inviteId: late.inviteId, role: 'ORG_ADMIN', trigger: 'org_member_removed' },
        });
        expect(JSON.stringify(row)).not.toContain('@');
        // Somebody else's stays open.
        expect(await prisma.orgInvite.findUnique({ where: { id: other.invite.id } })).toMatchObject({ revokedAt: null });
    });
});

describe('the Team panel, after the client changed the role', () => {
    it('still lists the member of staff, assigning again changes nothing, and taking them off works', async () => {
        const f = await firm();
        await assignStaffToClient(f.ctx, f.client.id, f.staff);
        await setClientRole(f.client, f.partner, f.staff, 'ADMIN');

        const team = await listClientTeam(f.ctx, f.client.id);
        expect(team.assigned.map((p) => p.userId)).toEqual([f.staff]);
        expect(team.available).toEqual([]);
        expect(await assignStaffToClient(f.ctx, f.client.id, f.staff)).toEqual({ assigned: false });

        await unassignStaffFromClient(f.ctx, f.client.id, f.staff);
        expect(await membership(f.client, f.staff)).toBeNull();
        expect(await audited(f.client, 'FIRM_STAFF_UNASSIGNED', f.staff)).toMatchObject({ role: 'ADMIN' });
    });

    it('takes off neither a manager, whose row is the firm’s fan-out, nor a client’s Partner', async () => {
        const f = await firm();
        expect(await membership(f.client, f.manager)).toMatchObject({ role: 'ADMIN', provisionedByOrgId: f.org.id });
        await expect(unassignStaffFromClient(f.ctx, f.client.id, f.manager)).rejects.toMatchObject({ status: 404 });
        expect((await membership(f.client, f.manager))?.role).toBe('ADMIN');

        await assignStaffToClient(f.ctx, f.client.id, f.staff);
        await setClientRole(f.client, f.partner, f.staff, 'OWNER');
        expect((await listClientTeam(f.ctx, f.client.id)).assigned).toEqual([]);
        await expect(unassignStaffFromClient(f.ctx, f.client.id, f.staff)).rejects.toMatchObject({ status: 404 });
        expect((await membership(f.client, f.staff))?.role).toBe('OWNER');
    });
});

describe('becoming staff', () => {
    it('hands over every client they opened, takes back every other one, and records each', async () => {
        const f = await firm();
        const x = await open(f.org, f.manager);
        const y = await open(f.org, f.manager);
        // A fan-out row the client has since given another role goes too.
        const z = await open(f.org, f.partner);
        await prisma.tenantMembership.update({
            where: { id: (await membership(z, f.manager))!.id },
            data: { role: 'AUDITOR' },
        });

        const result = await changeOrgMemberRole(f.ctx, { userId: f.manager, role: 'ORG_READER' });

        expect(result.transition).toBe('admin_to_reader');
        expect(result.handedOver?.map((h) => [h.tenantId, h.promoted]).sort()).toEqual(
            [
                [x.id, true],
                [y.id, true],
            ].sort(),
        );
        for (const c of [f.client, x, y, z]) {
            expect(await membership(c, f.manager)).toBeNull();
            await expect(workspace(c, f.manager)).rejects.toBeDefined();
        }
        for (const c of [x, y]) {
            expect(await membership(c, f.partner)).toMatchObject({ role: 'OWNER', provisionedByOrgId: null });
            expect(await audited(c, 'FIRM_CLIENT_OWNERSHIP_HANDED_OVER', f.manager)).toMatchObject({
                operation: 'org_member_demoted',
                targetUserId: f.manager,
                newOwnerUserId: f.partner,
                newOrgRole: 'ORG_READER',
            });
        }
        expect(await audited(f.client, 'ORG_ADMIN_DEPROVISIONED', f.manager)).toBeDefined();
        expect(await audited(z, 'FIRM_STAFF_UNASSIGNED', f.manager)).toMatchObject({ role: 'AUDITOR' });
        const org = await prisma.orgAuditLog.findFirstOrThrow({
            where: { organizationId: f.org.id, action: 'ORG_MEMBER_ROLE_CHANGED', targetUserId: f.manager },
            select: { detailsJson: true },
        });
        expect(org.detailsJson).toMatchObject({ handedOverClientCount: 2 });

        // Now ordinary staff: on no client, and assignable to one.
        const team = await listClientTeam(f.ctx, x.id);
        expect(team.assigned).toEqual([]);
        expect(team.available.map((p) => p.userId)).toContain(f.manager);
        await assignStaffToClient(f.ctx, x.id, f.manager);
        expect((await workspace(x, f.manager)).membershipRole).toBe('AUDITOR');
    });

    it('is refused to somebody demoting themselves while they own clients, and changes nothing', async () => {
        const f = await firm();
        const x = await open(f.org, f.manager);
        await expect(
            changeOrgMemberRole(await orgCtx(f.org, f.manager), { userId: f.manager, role: 'ORG_READER' }),
        ).rejects.toMatchObject({ status: 409, details: { reason: 'CLIENT_OWNERSHIP_NEEDS_HANDOVER' } });
        expect(await orgRole(f.org, f.manager)).toBe('ORG_ADMIN');
        expect((await membership(x, f.manager))?.role).toBe('OWNER');
        expect((await membership(f.client, f.manager))?.role).toBe('ADMIN');
    });

    it('is refused to a caller who holds a custom role in a client they would take', async () => {
        const f = await firm();
        const x = await open(f.org, f.manager);
        const role = await prisma.tenantCustomRole.create({
            data: { tenantId: x.id, name: `Lead ${RUN}`, baseRole: 'ADMIN', permissionsJson: {} },
        });
        await prisma.tenantMembership.update({
            where: { id: (await membership(x, f.partner))!.id },
            data: { customRoleId: role.id },
        });
        await expect(changeOrgMemberRole(f.ctx, { userId: f.manager, role: 'ORG_READER' })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'BUILT_IN_SCOPE_ROLE_CARRIES_NO_CUSTOM_ROLE' },
        });
        expect(await orgRole(f.org, f.manager)).toBe('ORG_ADMIN');
        expect((await membership(x, f.manager))?.role).toBe('OWNER');
    });

    it('is not held up by a client the firm has since deleted, even for themselves', async () => {
        const f = await firm();
        const gone = await open(f.org, f.manager);
        await deleteTenantUnderOrg(f.ctx, gone.id);
        const result = await changeOrgMemberRole(await orgCtx(f.org, f.manager), {
            userId: f.manager,
            role: 'ORG_READER',
        });
        expect(result.handedOver).toBeUndefined();
        expect(await orgRole(f.org, f.manager)).toBe('ORG_READER');
        expect(await membership(gone, f.manager)).toBeNull();
    });
});

describe('a client the firm has deleted', () => {
    it('is recorded as released, never as handed over, and is not in the count', async () => {
        const f = await firm();
        const gone = await open(f.org, f.manager);
        const kept = await open(f.org, f.manager);
        await deleteTenantUnderOrg(f.ctx, gone.id);

        const result = await removeOrgMember(f.ctx, { userId: f.manager });

        expect(result.handedOver).toEqual([{ tenantId: kept.id, promoted: true }]);
        expect(await membership(gone, f.manager)).toBeNull();
        expect(await audited(gone, 'FIRM_CLIENT_OWNERSHIP_HANDED_OVER', f.manager)).toBeUndefined();
        expect(await audited(gone, 'FIRM_STAFF_UNASSIGNED', f.manager)).toMatchObject({ role: 'OWNER' });
        const org = await prisma.orgAuditLog.findFirstOrThrow({
            where: { organizationId: f.org.id, action: 'ORG_MEMBER_REMOVED', targetUserId: f.manager },
            select: { detailsJson: true },
        });
        expect(org.detailsJson).toMatchObject({ handedOverClientCount: 1 });
    });
});

describe('Inflect Compliance, as before', () => {
    it('a demoted admin keeps the workspaces they opened, and a leaver a role the workspace gave them', async () => {
        const org = await makeOrg('COMPLIANCE');
        const owner = await person(org, 'ORG_OWNER');
        const admin = await person(org, 'ORG_OWNER');
        const opened = await open(org, admin);
        expect(await membership(opened, admin)).toMatchObject({ role: 'OWNER', provisionedByOrgId: null });
        const other = await open(org, owner);
        await prisma.tenantMembership.update({
            where: { id: (await membership(other, admin))!.id },
            data: { role: 'EDITOR' },
        });
        const ctx = await orgCtx(org, owner);

        const result = await changeOrgMemberRole(ctx, { userId: admin, role: 'ORG_READER' });
        expect(result.handedOver).toBeUndefined();
        expect((await membership(opened, admin))?.role).toBe('OWNER');
        expect((await membership(other, admin))?.role).toBe('EDITOR');

        await removeOrgMember(ctx, { userId: admin });
        expect((await membership(opened, admin))?.role).toBe('OWNER');
        expect((await membership(other, admin))?.role).toBe('EDITOR');
    });
});

describe('at the same moment', () => {
    const TX = { timeout: 30_000, maxWait: 10_000 };
    const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

    /**
     * Start an assignment and stop it between its read of the staff and its
     * commit: the new row's key onto the client waits for a lock held here.
     */
    async function assignmentInFlight(f: Awaited<ReturnType<typeof firm>>) {
        let release!: () => void;
        const held = new Promise<void>((r) => (release = r));
        let locked!: () => void;
        const isLocked = new Promise<void>((r) => (locked = r));
        const barrier = prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SELECT 1 FROM "Tenant" WHERE "id" = $1 FOR UPDATE`, f.client.id);
            locked();
            await held;
        }, TX);
        await isLocked;
        const assigning = assignStaffToClient(f.ctx, f.client.id, f.staff);
        await sleep(300);
        return {
            finish: async () => {
                release();
                await barrier;
                return assigning;
            },
        };
    }

    it('an assignment caught by the person leaving does not outlive it', async () => {
        const f = await firm();
        const inFlight = await assignmentInFlight(f);
        const leaving = removeOrgMember(f.ctx, { userId: f.staff });
        await sleep(300);
        await Promise.all([inFlight.finish(), leaving]);
        expect(await orgRole(f.org, f.staff)).toBeNull();
        expect(await membership(f.client, f.staff)).toBeNull();
    });

    it('an assignment caught by the person’s promotion is replaced by the Manager’s access', async () => {
        const f = await firm();
        const inFlight = await assignmentInFlight(f);
        const promoting = changeOrgMemberRole(f.ctx, { userId: f.staff, role: 'ORG_ADMIN' });
        await sleep(300);
        await Promise.all([inFlight.finish(), promoting]);
        expect(await membership(f.client, f.staff)).toMatchObject({ role: 'ADMIN', provisionedByOrgId: f.org.id });
    });

    it('a promotion waits for a role change being saved in one of the person’s clients', async () => {
        const f = await firm();
        await assignStaffToClient(f.ctx, f.client.id, f.staff);
        let promoting: ReturnType<typeof changeOrgMemberRole> | undefined;
        // The lock `updateTenantMemberRole` holds from its read to its write.
        await prisma.$transaction(async (tx) => {
            await lockTenantOwners(tx, f.client.id);
            promoting = changeOrgMemberRole(f.ctx, { userId: f.staff, role: 'ORG_ADMIN' });
            await sleep(500);
            expect(await membership(f.client, f.staff)).toMatchObject({ role: 'AUDITOR' });
        }, TX);
        await promoting;
        expect(await membership(f.client, f.staff)).toMatchObject({ role: 'ADMIN' });
    });

    it('every overlap ends in a named refusal or a result, never a deadlock, and leaves nobody behind', async () => {
        for (let i = 0; i < 4; i++) {
            const f = await firm();
            const x = await open(f.org, f.manager);
            const manager = await orgCtx(f.org, f.manager);
            const row = (await assignStaffToClient(f.ctx, x.id, f.staff), await membership(x, f.staff))!;
            const inX = await tenantCtx(x, f.manager);
            const results = await Promise.allSettled([
                assignStaffToClient(f.ctx, f.client.id, f.staff),
                unassignStaffFromClient(manager, x.id, f.staff),
                updateTenantMemberRole(inX, { membershipId: row.id, role: 'ADMIN' }),
                changeOrgMemberRole(manager, { userId: f.staff, role: 'ORG_ADMIN' }),
                removeOrgMember(f.ctx, { userId: f.staff }),
                changeOrgMemberRole(f.ctx, { userId: f.manager, role: 'ORG_READER' }),
            ]);
            for (const r of results) {
                if (r.status === 'rejected') {
                    expect([403, 404, 409]).toContain((r.reason as { status?: number }).status);
                }
            }
            // Whoever is not in the firm holds no client; staff hold only an assignment.
            for (const u of [f.staff, f.manager]) {
                const role = await orgRole(f.org, u);
                for (const c of [f.client, x]) {
                    const m = await membership(c, u);
                    if (role === null) expect(m).toBeNull();
                    if (role === 'ORG_ADMIN') expect(m).not.toBeNull();
                    if (role === 'ORG_READER' && u === f.manager) expect(m).toBeNull();
                }
            }
            for (const c of [f.client, x]) {
                expect(
                    await prisma.tenantMembership.count({ where: { tenantId: c.id, role: 'OWNER', status: 'ACTIVE' } }),
                ).toBeGreaterThanOrEqual(1);
            }
        }
    });
});
