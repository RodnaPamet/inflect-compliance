/**
 * Infleqt Audit 2c (#6233) against a real database: the one writer of the
 * CLIENT role.
 *
 *   - a partner invites a person at the audited company with a level; the
 *     invitation carries the level (CHECK "TenantInvite_client_level_iff_client")
 *     and redemption makes a CLIENT membership at that level;
 *   - a partner changes a Client's level in place, audited before and after;
 *   - a person who belongs to the workspace in another role is refused, at the
 *     invitation and again at redemption (owner decision 51);
 *   - no other invitation moves a Client's membership into a firm role, and a
 *     pending Client invitation is not overwritten by another role's;
 *   - a workspace outside the audit edition takes no Client, at the invitation
 *     and at redemption.
 */
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { inviteTokenOf } from '../helpers/invite-link';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashInviteToken } from '@/lib/auth/invite-token';
import { hashForLookup } from '@/lib/security/encryption';
import {
    CLIENT_INVITE_NOT_IN_EDITION,
    CLIENT_INVITE_OTHER_ROLE,
    CLIENT_MEMBERSHIP_STAYS_CLIENT,
    INVITE_PENDING_FOR_ANOTHER_ROLE,
    createInviteToken,
    redeemInvite,
} from '@/app-layer/usecases/tenant-invites';
import {
    CLIENT_LEVEL_CHANGED,
    inviteClientPerson,
    listClientPeople,
    setClientLevel,
} from '@/app-layer/usecases/client-people';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { workspacesAskingForCode } from '@/lib/auth/workspace-mfa';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const ORG_A = 'client-invite-it-org-a';
const ORG_B = 'client-invite-it-org-b';
const ORG_C = 'client-invite-it-org-c';
const A = 'client-invite-it-a';
const B = 'client-invite-it-b';
const C = 'client-invite-it-c';
const EMAIL = '@client-invite-it.test';
const CHECK = 'TenantInvite_client_level_iff_client';

const people: Record<string, string> = {};
/** The inviter in each workspace: an ADMIN (a manager of the firm), who holds `admin.members`. */
const owner: Record<string, RequestContext> = {};

const addr = (key: string) => `${key}${EMAIL}`;
/** Every person this file creates, so teardown can find them by lookup hash. */
const USER_KEYS = [
    ...[A, B, C].map((t) => `owner-${t}`),
    'staffer',
    'cfo',
    'clerk',
    'switcher',
    'late',
];

async function clear() {
    for (const t of [A, B, C]) {
        await prisma.tenantInvite.deleteMany({ where: { tenantId: t } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: t } });
    }
    await deleteAuditRowsForTenants(prisma, [A, B, C]);
    await prisma.tenant.deleteMany({ where: { id: { in: [A, B, C] } } });
    await prisma.organization.deleteMany({ where: { id: { in: [ORG_A, ORG_B, ORG_C] } } });
    // By the lookup hash: the address column is encrypted, so a filter on it
    // matches nothing and a re-run would collide on User_emailHash_key.
    await prisma.user.deleteMany({ where: { emailHash: { in: USER_KEYS.map((k) => hashForLookup(addr(k))) } } });
}

async function user(key: string): Promise<string> {
    if (!USER_KEYS.includes(key)) throw new Error(`add ${key} to USER_KEYS`);
    const email = addr(key);
    const u = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } });
    people[key] = u.id;
    return u.id;
}

async function ownerOf(tenantId: string) {
    const userId = await user(`owner-${tenantId}`);
    // ADMIN rather than OWNER: a bare membership delete of the last OWNER is
    // refused by the last-OWNER trigger, which would stop the teardown.
    await prisma.tenantMembership.create({ data: { tenantId, userId, role: Role.ADMIN } });
    owner[tenantId] = makeRequestContext('ADMIN', { tenantId, tenantSlug: tenantId, userId });
}

beforeAll(async () => {
    await clear();
    await prisma.organization.create({ data: { id: ORG_A, name: 'Audit firm A', slug: ORG_A, productEdition: 'AUDIT' } });
    await prisma.organization.create({ data: { id: ORG_B, name: 'Audit firm B', slug: ORG_B, productEdition: 'AUDIT' } });
    await prisma.organization.create({ data: { id: ORG_C, name: 'Compliance org', slug: ORG_C, productEdition: 'COMPLIANCE' } });
    await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: ORG_A } });
    await prisma.tenant.create({ data: { id: B, name: B, slug: B, organizationId: ORG_B } });
    await prisma.tenant.create({ data: { id: C, name: C, slug: C, organizationId: ORG_C } });
    for (const t of [A, B, C]) await ownerOf(t);
    const staffer = await user('staffer');
    await prisma.tenantMembership.create({ data: { tenantId: A, userId: staffer, role: Role.AUDITOR } });
}, 60_000);

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

describe('the invitation carries the level, and only a Client invitation does', () => {
    it('the CHECK is present and validated', async () => {
        const rows = await prisma.$queryRawUnsafe<Array<{ convalidated: boolean }>>(
            `SELECT convalidated FROM pg_constraint WHERE conname = $1`,
            CHECK,
        );
        expect(rows).toEqual([{ convalidated: true }]);
    });

    it('refuses a level on another role, and a Client invitation with none', async () => {
        const base = {
            tenantId: A,
            tokenHash: hashInviteToken('tok-check'),
            invitedById: owner[A].userId,
            expiresAt: new Date(Date.now() + 60_000),
        };
        await expect(
            prisma.tenantInvite.create({ data: { ...base, email: addr('check-1'), role: Role.READER, clientLevel: 'MANAGER' } }),
        ).rejects.toEqual(expect.objectContaining({ message: expect.stringContaining(CHECK) }));
        await expect(
            prisma.tenantInvite.create({ data: { ...base, tokenHash: hashInviteToken('tok-check-2'), email: addr('check-2'), role: Role.CLIENT } }),
        ).rejects.toEqual(expect.objectContaining({ message: expect.stringContaining(CHECK) }));
    });
});

describe('invite, redeem, change the level', () => {
    it('a partner invites a client manager; redemption makes a CLIENT membership at that level', async () => {
        const { invite, url } = await inviteClientPerson(owner[A], { email: addr('cfo'), level: 'MANAGER' });
        expect(invite).toMatchObject({ role: 'CLIENT', clientLevel: 'MANAGER' });

        const userId = await user('cfo');
        const result = await redeemInvite({ token: inviteTokenOf(url), userId, userEmail: addr('cfo') });
        expect(result).toMatchObject({ tenantId: A, role: 'CLIENT' });

        const membership = await prisma.tenantMembership.findUniqueOrThrow({
            where: { tenantId_userId: { tenantId: A, userId } },
            select: { role: true, status: true, clientLevel: true },
        });
        expect(membership).toEqual({ role: 'CLIENT', status: 'ACTIVE', clientLevel: 'MANAGER' });
    });

    it('a re-issued pending Client invitation takes the new level', async () => {
        await inviteClientPerson(owner[A], { email: addr('clerk'), level: 'MANAGER' });
        const { invite } = await inviteClientPerson(owner[A], { email: addr('clerk'), level: 'CONTRIBUTOR' });
        expect(invite.clientLevel).toBe('CONTRIBUTOR');
    });

    it('the section lists the Clients and the invitations still waiting', async () => {
        const view = await listClientPeople(owner[A]);
        expect(view.people.map((p) => [p.userId, p.level])).toEqual([[people.cfo, 'MANAGER']]);
        expect(view.invites.map((i) => [i.email, i.level])).toEqual([[addr('clerk'), 'CONTRIBUTOR']]);
    });

    it('a partner changes a Client’s level in place, audited before and after', async () => {
        const membership = await prisma.tenantMembership.findUniqueOrThrow({
            where: { tenantId_userId: { tenantId: A, userId: people.cfo } },
            select: { id: true },
        });
        await expect(setClientLevel(owner[A], { membershipId: membership.id, level: 'CONTRIBUTOR' })).resolves.toEqual({
            membershipId: membership.id,
            level: 'CONTRIBUTOR',
            changed: true,
        });
        const row = await prisma.auditLog.findFirst({
            where: { tenantId: A, action: CLIENT_LEVEL_CHANGED, entityId: membership.id },
            select: { detailsJson: true },
        });
        expect(row?.detailsJson).toMatchObject({
            targetUserId: people.cfo,
            before: { clientLevel: 'MANAGER' },
            after: { clientLevel: 'CONTRIBUTOR' },
        });
        // The same level again changes nothing.
        await expect(setClientLevel(owner[A], { membershipId: membership.id, level: 'CONTRIBUTOR' })).resolves.toMatchObject({
            changed: false,
        });
    });

    it('a firm member has no level to change', async () => {
        const staffer = await prisma.tenantMembership.findUniqueOrThrow({
            where: { tenantId_userId: { tenantId: A, userId: people.staffer } },
            select: { id: true },
        });
        await expect(setClientLevel(owner[A], { membershipId: staffer.id, level: 'MANAGER' })).rejects.toMatchObject({
            status: 404,
        });
    });
});

describe('somebody is never both the firm’s and the client’s in one workspace', () => {
    it('a firm member cannot be invited as a client', async () => {
        await expect(inviteClientPerson(owner[A], { email: addr('staffer'), level: 'CONTRIBUTOR' })).rejects.toMatchObject({
            status: 409,
            details: { reason: CLIENT_INVITE_OTHER_ROLE },
        });
        expect(await prisma.tenantInvite.count({ where: { tenantId: A, email: addr('staffer') } })).toBe(0);
    });

    it('a Client invitation redeemed onto a membership in another role is refused, and the role stands', async () => {
        const { url } = await inviteClientPerson(owner[A], { email: addr('switcher'), level: 'CONTRIBUTOR' });
        const userId = await user('switcher');
        // Joined the firm by another path while the invitation waited.
        await prisma.tenantMembership.create({ data: { tenantId: A, userId, role: Role.READER, status: 'DEACTIVATED' } });
        await expect(redeemInvite({ token: inviteTokenOf(url), userId, userEmail: addr('switcher') })).rejects.toMatchObject({
            status: 409,
            details: { reason: CLIENT_INVITE_OTHER_ROLE },
        });
        const membership = await prisma.tenantMembership.findUniqueOrThrow({
            where: { tenantId_userId: { tenantId: A, userId } },
            select: { role: true, clientLevel: true },
        });
        expect(membership).toEqual({ role: 'READER', clientLevel: null });
    });

    it('no firm invitation moves a Client’s membership into a firm role', async () => {
        await prisma.tenantMembership.update({
            where: { tenantId_userId: { tenantId: A, userId: people.cfo } },
            data: { status: 'DEACTIVATED' },
        });
        await expect(createInviteToken(owner[A], { email: addr('cfo'), role: Role.AUDITOR })).rejects.toMatchObject({
            status: 409,
            details: { reason: CLIENT_MEMBERSHIP_STAYS_CLIENT },
        });
        await prisma.tenantMembership.update({
            where: { tenantId_userId: { tenantId: A, userId: people.cfo } },
            data: { status: 'ACTIVE' },
        });
    });

    it('a pending Client invitation is not overwritten by another role’s', async () => {
        await expect(createInviteToken(owner[A], { email: addr('clerk'), role: Role.AUDITOR })).rejects.toMatchObject({
            status: 409,
            details: { reason: INVITE_PENDING_FOR_ANOTHER_ROLE },
        });
        const inv = await prisma.tenantInvite.findUniqueOrThrow({
            where: { tenantId_email: { tenantId: A, email: addr('clerk') } },
            select: { role: true, clientLevel: true },
        });
        expect(inv).toEqual({ role: 'CLIENT', clientLevel: 'CONTRIBUTOR' });
    });

    it('sign-in redeems a pending Client invitation, at its level', async () => {
        const userId = await user('clerk');
        const { redeemPendingInvitesByEmail } = await import('@/app-layer/usecases/tenant-invites');
        const redeemed = await redeemPendingInvitesByEmail({ userId, userEmail: addr('clerk') });
        expect(redeemed.map((r) => [r.tenantId, r.role])).toEqual([[A, 'CLIENT']]);
        const membership = await prisma.tenantMembership.findUniqueOrThrow({
            where: { tenantId_userId: { tenantId: A, userId } },
            select: { role: true, clientLevel: true },
        });
        expect(membership).toEqual({ role: 'CLIENT', clientLevel: 'CONTRIBUTOR' });
    });
});

describe('only the audit edition takes a Client', () => {
    it('a compliance workspace refuses the invitation, writing nothing', async () => {
        await expect(inviteClientPerson(owner[C], { email: addr('outsider'), level: 'MANAGER' })).rejects.toMatchObject({
            status: 403,
            details: { reason: NOT_IN_EDITION },
        });
        await expect(listClientPeople(owner[C])).rejects.toMatchObject({ status: 403 });
        expect(await prisma.tenantInvite.count({ where: { tenantId: C } })).toBe(0);
    });

    it('a workspace that left the audit edition redeems no Client invitation', async () => {
        const { url } = await inviteClientPerson(owner[B], { email: addr('late'), level: 'MANAGER' });
        await prisma.organization.update({ where: { id: ORG_B }, data: { productEdition: 'COMPLIANCE' } });
        try {
            const userId = await user('late');
            await expect(redeemInvite({ token: inviteTokenOf(url), userId, userEmail: addr('late') })).rejects.toMatchObject({
                status: 409,
                details: { reason: CLIENT_INVITE_NOT_IN_EDITION },
            });
            expect(await prisma.tenantMembership.count({ where: { tenantId: B, userId } })).toBe(0);
        } finally {
            await prisma.organization.update({ where: { id: ORG_B }, data: { productEdition: 'AUDIT' } });
        }
    });
});

describe('a Client always owes an MFA code (2d)', () => {
    it('a Client is asked in a workspace whose policy is DISABLED; a firm member there is not', async () => {
        // Workspace A has no security settings row, so its policy reads DISABLED.
        expect(await prisma.tenantSecuritySettings.count({ where: { tenantId: A } })).toBe(0);
        expect(await workspacesAskingForCode(people.clerk, [A])).toEqual([A]);
        expect(await workspacesAskingForCode(people.staffer, [A])).toEqual([]);
    });
});
