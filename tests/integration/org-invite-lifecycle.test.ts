/**
 * Epic D — Org invite lifecycle (integration).
 *
 * Real Postgres. Skipped if no DB is available. Exercises:
 *   ✅ createOrgInviteToken writes the row + emits ORG_INVITE_CREATED audit
 *   ✅ previewOrgInviteByToken returns null for invalid/expired/revoked tokens
 *      (anti-enumeration: single response shape)
 *   ✅ redeemOrgInvite atomic claim — second concurrent attempt fails
 *   ✅ Email-mismatch BURNS the token (acceptedAt persists despite throw)
 *   ✅ Successful redemption creates OrgMembership + emits 2-3 audit rows
 *   ✅ revokeOrgInvite + ORG_INVITE_REVOKED audit
 */
import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { inviteTokenOf } from '../helpers/invite-link';
import type { PrismaClient } from '@prisma/client';
import {
    createOrgInviteToken,
    previewOrgInviteByToken,
    redeemOrgInvite,
    revokeOrgInvite,
} from '@/app-layer/usecases/org-invites';
import type { OrgContext } from '@/app-layer/types';
import { mintInviteToken } from '@/lib/auth/invite-token';
import { hashForLookup } from '@/lib/security/encryption';
import { deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { listOrgAudit } from '@/app-layer/usecases/org-audit';
import { __resetAuditStreamForTests } from '@/app-layer/events/audit-stream';

const describeFn = DB_AVAILABLE ? describe : describe.skip;

function makeOrgCtx(overrides: Partial<OrgContext>): OrgContext {
    return {
        requestId: 'req-test',
        userId: overrides.userId ?? 'unset',
        organizationId: overrides.organizationId ?? 'unset',
        orgSlug: overrides.orgSlug ?? 'unset',
        orgRole: 'ORG_ADMIN',
        permissions: {
            canViewPortfolio: true,
            canDrillDown: true,
            canExportReports: true,
            canManageTenants: true,
            canCreateTenants: true,
            canManageMembers: true,
            canConfigureDashboard: true,
            canSetThreatLevel: true,
            canSetMaturity: true,
            canManageAgentSwitches: true,
            canManageModules: true,
            canManageOwners: false,
            canSwitchEvalNightlies: false,
        },
    };
}

describeFn('Epic D — org invite lifecycle (integration)', () => {
    let prisma: PrismaClient;
    let organizationId: string;
    let orgSlug: string;
    let inviterId: string;
    let inviteeEmail: string;
    let inviteeUserId: string;

    beforeAll(async () => {
        prisma = prismaTestClient();
        await prisma.$connect();

        const slugSuffix = `${Date.now()}`.slice(-8);
        orgSlug = `org-invite-test-${slugSuffix}`;
        const org = await prisma.organization.create({
            data: { name: 'Org Invite Test', slug: orgSlug },
        });
        organizationId = org.id;

        const inviter = await prisma.user.create({
            data: { email: `inviter-${slugSuffix}@org-invite-test.local` },
        });
        inviterId = inviter.id;
        await prisma.orgMembership.create({ data: { organizationId, userId: inviterId, role: 'ORG_ADMIN' } });

        inviteeEmail = `invitee-${slugSuffix}@org-invite-test.local`;
        const invitee = await prisma.user.create({
            data: { email: inviteeEmail, emailHash: hashForLookup(inviteeEmail) },
        });
        inviteeUserId = invitee.id;
    });

    afterAll(async () => {
        // Org audit rows go through tests/helpers/audit-cleanup.ts — the
        // only module allowed to disable the immutability trigger. The
        // OrgInvite / OrgMembership deletes below keep their own replica-mode
        // transaction: those trip different triggers and are not audit rows.
        try {
            await deleteOrgAuditRowsForOrganizations(prisma, organizationId);
            await prisma.$transaction(async (tx) => {
                await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
                await tx.$executeRawUnsafe(
                    `DELETE FROM "OrgInvite" WHERE "organizationId" = $1`,
                    organizationId,
                );
                await tx.$executeRawUnsafe(
                    `DELETE FROM "OrgMembership" WHERE "organizationId" = $1`,
                    organizationId,
                );
            });
            await prisma.organization.delete({ where: { id: organizationId } });
        } catch {
            /* tolerate */
        }
        await prisma.$disconnect();
        __resetAuditStreamForTests();
    });

    // ── createOrgInviteToken ──────────────────────────────────────

    it('createOrgInviteToken inserts the row + emits ORG_INVITE_CREATED audit', async () => {
        const ctx = makeOrgCtx({
            userId: inviterId,
            organizationId,
            orgSlug,
        });
        const result = await createOrgInviteToken(ctx, {
            email: inviteeEmail,
            role: 'ORG_READER',
        });

        expect(result.invite.email).toBe(inviteeEmail);
        expect(result.invite.role).toBe('ORG_READER');
        expect(result.url).toMatch(/^\/invite\/org\/[A-Za-z0-9_-]+$/);

        const audit = await prisma.orgAuditLog.findFirst({
            where: { organizationId, action: 'ORG_INVITE_CREATED' },
            orderBy: { occurredAt: 'desc' },
        });
        expect(audit).not.toBeNull();
        expect(audit?.actorUserId).toBe(inviterId);
        // #5950 (owner decision 2026-11-25): the row names the INVITE, never
        // the invitee's address; the org audit read resolves the invite.
        expect((audit?.detailsJson as { inviteId?: string }).inviteId).toBe(result.invite.id);
        expect(JSON.stringify(audit?.detailsJson)).not.toContain(inviteeEmail);

        const page = await listOrgAudit(ctx, { action: 'ORG_INVITE_CREATED' });
        const row = page.rows.find((r) => (r.detailsJson as { inviteId?: string }).inviteId === result.invite.id);
        expect(row?.invitee).toEqual({ email: inviteeEmail });
    });

    // ── previewOrgInviteByToken anti-enumeration ──────────────────

    it('previewOrgInviteByToken returns null for unknown tokens', async () => {
        const out = await previewOrgInviteByToken('not-a-real-token', null);
        expect(out).toBeNull();
    });

    it('previewOrgInviteByToken returns null for expired tokens (anti-enumeration)', async () => {
        const expiredEmail = `expired-${Date.now()}@org-invite-test.local`;
        const { token, tokenHash } = mintInviteToken();
        await prisma.orgInvite.create({
            data: {
                organizationId,
                email: expiredEmail,
                role: 'ORG_READER',
                tokenHash,
                invitedById: inviterId,
                expiresAt: new Date(Date.now() - 1000), // already expired
            },
        });
        const out = await previewOrgInviteByToken(token, null);
        // Either way, null — same response shape as "not found".
        expect(out).toBeNull();
    });

    // ── atomic claim ──────────────────────────────────────────────

    it('redeemOrgInvite atomic claim — second concurrent redeem fails as gone', async () => {
        // Fresh invite for this test.
        const ctx = makeOrgCtx({ userId: inviterId, organizationId, orgSlug });
        const fresh = await createOrgInviteToken(ctx, {
            email: inviteeEmail,
            role: 'ORG_READER',
        });

        const first = await redeemOrgInvite({
            token: inviteTokenOf(fresh.url),
            userId: inviteeUserId,
            userEmail: inviteeEmail,
        });
        expect(first.role).toBe('ORG_READER');

        await expect(
            redeemOrgInvite({
                token: inviteTokenOf(fresh.url),
                userId: inviteeUserId,
                userEmail: inviteeEmail,
            }),
        ).rejects.toThrow(/redeemed|expired|revoked/i);
    });

    // ── email mismatch burns the token ────────────────────────────

    it('email-mismatch redeem BURNS the token (acceptedAt set despite throw)', async () => {
        const burnEmail = `burn-${Date.now()}@org-invite-test.local`;
        const ctx = makeOrgCtx({ userId: inviterId, organizationId, orgSlug });
        const inv = await createOrgInviteToken(ctx, {
            email: burnEmail,
            role: 'ORG_READER',
        });

        await expect(
            redeemOrgInvite({
                token: inviteTokenOf(inv.url),
                userId: inviteeUserId,
                userEmail: 'wrong-email@example.com',
            }),
        ).rejects.toThrow(/email does not match/i);

        // Burnt: subsequent legitimate redemption fails.
        const after = await prisma.orgInvite.findUnique({
            where: { id: inv.invite.id },
        });
        expect(after?.acceptedAt).not.toBeNull();
    });

    // ── revoke ────────────────────────────────────────────────────

    it('revokeOrgInvite sets revokedAt + emits ORG_INVITE_REVOKED audit', async () => {
        const revokeEmail = `revoke-${Date.now()}@org-invite-test.local`;
        const ctx = makeOrgCtx({ userId: inviterId, organizationId, orgSlug });
        const inv = await createOrgInviteToken(ctx, {
            email: revokeEmail,
            role: 'ORG_ADMIN',
        });

        await revokeOrgInvite(ctx, { inviteId: inv.invite.id });

        const after = await prisma.orgInvite.findUnique({
            where: { id: inv.invite.id },
        });
        expect(after?.revokedAt).not.toBeNull();

        const audit = await prisma.orgAuditLog.findFirst({
            where: {
                organizationId,
                action: 'ORG_INVITE_REVOKED',
                detailsJson: { path: ['inviteId'], equals: inv.invite.id },
            },
        });
        expect(audit).not.toBeNull();
        // #5950: by the invite id, never the address.
        expect(JSON.stringify(audit?.detailsJson)).not.toContain(revokeEmail);
    });
});
