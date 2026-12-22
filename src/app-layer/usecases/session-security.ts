/**
 * Session Security Usecases
 *
 * Session revocation for JWT-based sessions:
 * - revokeUserSessions: every session of a target user (ADMIN or self)
 * - revokeOtherSessions: every session of the caller EXCEPT the one making the
 *   request ("Sign Out Other Sessions")
 * - revokeAllTenantSessions: every session of this tenant's ACTIVE members,
 *   the caller's current session excepted (ADMIN-only)
 * - getUserSessionVersion: read current sessionVersion (for JWT callback)
 *
 * DESIGN: Two revocation mechanisms, both checked by the auth.ts JWT callback,
 * which throws `SessionRevokedError` on either (#4119):
 *
 *   - `User.sessionVersion` — bumping it invalidates EVERY JWT the person holds,
 *     the one making the request included. It is how "revoke everything" works.
 *   - `UserSession.revokedAt` (Epic C.3) — one row per sign-in, named by the
 *     JWT's `userSessionId`. Stamping rows revokes those sign-ins only, which is
 *     the only way to sign out a person's OTHER sessions and keep this one.
 *
 * A session belongs to the person, not to a tenant: either mechanism signs the
 * person out of every workspace they belong to. So an administrator uses them
 * only on somebody they may reach that far (`lib/auth/membership-agreement.ts`):
 * a member who joined this workspace themselves, or who belongs to no other
 * customer. For anybody else the sign-ins opened for THIS workspace are
 * revoked (`UserSession.tenantId`), and the result says it was limited to
 * them. A person's own sign-out always reaches all of their sessions.
 */
import { prisma } from '@/lib/prisma';
import type { RequestContext } from '../types';
import { forbidden, notFound } from '@/lib/errors/types';
import { announceSessionsRevoked, announceSignedOutEverywhere } from '@/lib/modules/access-changes';
import { logEvent } from '../events/audit';
import {
    isOwnerManagedRole,
    OWNER_MANAGED_SESSION_REVOKE_REFUSAL,
    ownerManagedSessionRevokeMessage,
} from '@/lib/roles';
import { readPersonReach, splitByReach, type PersonReach } from '@/lib/auth/membership-agreement';
import { assertActingAsPerson } from '../policies/person-only.policies';

// ─── Types ──────────────────────────────────────────────────────────

export interface SessionRevocationResult {
    userId: string;
    /** NULL when the version was left alone (`reach` is `THIS_WORKSPACE`). */
    newSessionVersion: number | null;
    /**
     * `THIS_WORKSPACE`: only the sign-ins opened for this workspace were
     * revoked, and the person's others are still live.
     */
    reach: PersonReach;
}

export interface OtherSessionsRevocationResult {
    userId: string;
    /**
     * TRUE when the session making the request was identified and left signed
     * in. FALSE when it could not be (no `userSessionId` on the token, or no
     * live row for it): then every session was revoked, this one included,
     * because "the others" cannot be told apart from it.
     */
    currentSessionKept: boolean;
    /** Sign-ins revoked by row. */
    sessionsRevoked: number;
}

export interface BulkRevocationResult {
    /** ACTIVE members whose sessions were revoked, the caller included. */
    usersAffected: number;
    /**
     * How many of them were signed out of this workspace only, their other
     * sign-ins left live.
     */
    usersLimitedToThisWorkspace: number;
    /**
     * Whether the session making the request is still signed in. FALSE only
     * when the caller is an ACTIVE member whose current session could not be
     * identified, and so was revoked with everyone else's.
     */
    currentSessionKept: boolean;
}

// ─── The caller's current session ───────────────────────────────────

/**
 * The session making this request, when it can be named: the JWT's
 * `userSessionId` (read by the route, passed in), and only when its row is the
 * caller's own and still live. A row that is revoked, expired, absent or
 * someone else's names no session to keep.
 */
async function liveOwnSession(
    userId: string,
    currentSessionId: string | null | undefined,
): Promise<string | null> {
    if (!currentSessionId) return null;
    const row = await prisma.userSession.findUnique({
        where: { sessionId: currentSessionId },
        select: { userId: true, revokedAt: true, expiresAt: true },
    });
    if (!row || row.userId !== userId || row.revokedAt) return null;
    if (row.expiresAt.getTime() <= Date.now()) return null;
    return currentSessionId;
}

/**
 * Every session of these users: the version bump, then their live rows
 * stamped. Two operations, for one `$transaction`; the second's count is the
 * number of sign-ins revoked by row.
 */
function revokeEverySession(userIds: string[], reason: string, now: Date) {
    return [
        prisma.user.updateMany({
            where: { id: { in: userIds } },
            data: { sessionVersion: { increment: 1 } },
        }),
        prisma.userSession.updateMany({
            where: { userId: { in: userIds }, revokedAt: null },
            data: { revokedAt: now, revokedReason: reason },
        }),
    ];
}

/** The live rows these users opened for this workspace — no version bump. */
function revokeSessionsOpenedFor(tenantId: string, userIds: string[], reason: string, now: Date) {
    return prisma.userSession.updateMany({
        where: { tenantId, userId: { in: userIds }, revokedAt: null },
        data: { revokedAt: now, revokedReason: reason },
    });
}

/** Every live row of this user's except the one named — no version bump. */
function revokeSessionsExcept(userId: string, keptSessionId: string, reason: string, now: Date) {
    return prisma.userSession.updateMany({
        where: { userId, revokedAt: null, sessionId: { not: keptSessionId } },
        data: { revokedAt: now, revokedReason: reason },
    });
}

// ─── Who may sign out whom ──────────────────────────────────────────

/**
 * Refuse revoking the sessions of a member who holds an OWNER-managed role
 * (OWNER, AI_ADMIN) unless the caller holds `admin.owner_management` — the
 * members page's rule for deactivating one (#4118), applied to the targeted
 * sign-out (owner decision, 2026-10-25). One's own sessions are always one's
 * own to revoke. Read on the membership's role whatever its status, as the
 * deactivation rule is.
 *
 * Used by `revokeUserSessions` and by `DELETE /admin/sessions` (one session
 * of one person). `revokeAllTenantSessions` does not ask it.
 */
export function assertMayRevokeSessionsOf(
    ctx: RequestContext,
    target: { userId: string; role: string },
): void {
    if (target.userId === ctx.userId) return;
    if (isOwnerManagedRole(target.role) && !ctx.appPermissions.admin.owner_management) {
        throw forbidden(ownerManagedSessionRevokeMessage(target.role), {
            reason: OWNER_MANAGED_SESSION_REVOKE_REFUSAL,
        });
    }
}

/** `assertMayRevokeSessionsOf`, reading the target's role in this tenant. */
export async function assertMayRevokeSessionsOfUser(ctx: RequestContext, targetUserId: string): Promise<void> {
    if (targetUserId === ctx.userId) return;
    const membership = await prisma.tenantMembership.findUnique({
        where: { tenantId_userId: { tenantId: ctx.tenantId, userId: targetUserId } },
        select: { role: true },
    });
    // No membership here: nothing owner-managed to protect. The caller's own
    // tenant check (a 404) still applies.
    if (!membership) return;
    assertMayRevokeSessionsOf(ctx, { userId: targetUserId, role: membership.role });
}

// ─── Revoke User Sessions ───────────────────────────────────────────

/**
 * Revokes all sessions for a target user by incrementing their sessionVersion
 * and stamping their live session rows.
 * - Self: always allowed
 * - Other user: ADMIN-only, and target must be in the same tenant. One this
 *   workspace may not reach everywhere is signed out of it alone (`reach`).
 * - An OWNER or AI_ADMIN target: only a holder of `admin.owner_management`
 *   (`assertMayRevokeSessionsOf`)
 */
export async function revokeUserSessions(
    ctx: RequestContext,
    targetUserId?: string,
): Promise<SessionRevocationResult> {
    const effectiveUserId = targetUserId || ctx.userId;

    // Non-admins can only revoke their own sessions
    if (effectiveUserId !== ctx.userId) {
        if (!ctx.permissions.canAdmin) {
            throw forbidden('Only admins can revoke other users\' sessions');
        }

        // Verify target user is in the same tenant
        const membership = await prisma.tenantMembership.findUnique({
            where: {
                tenantId_userId: {
                    tenantId: ctx.tenantId,
                    userId: effectiveUserId,
                },
            },
        });

        if (!membership) {
            throw notFound('Target user is not a member of this tenant');
        }
        assertMayRevokeSessionsOf(ctx, { userId: effectiveUserId, role: membership.role });
    }

    const isSelf = effectiveUserId === ctx.userId;
    const reach: PersonReach = isSelf ? 'EVERYWHERE' : await readPersonReach(ctx.tenantId, effectiveUserId);
    const reason = isSelf ? 'user:self' : `admin:${ctx.userId}`;
    const now = new Date();

    let newSessionVersion: number | null = null;
    if (reach === 'EVERYWHERE') {
        const [updated] = await prisma.$transaction([
            prisma.user.update({
                where: { id: effectiveUserId },
                data: { sessionVersion: { increment: 1 } },
                select: { id: true, sessionVersion: true },
            }),
            prisma.userSession.updateMany({
                where: { userId: effectiveUserId, revokedAt: null },
                data: { revokedAt: now, revokedReason: reason },
            }),
        ]);
        newSessionVersion = updated.sessionVersion;
    } else {
        await revokeSessionsOpenedFor(ctx.tenantId, [effectiveUserId], reason, now);
    }

    await announceSessionsRevoked([effectiveUserId]);
    await announceSignedOutEverywhere([effectiveUserId], null);

    // Audit
    const action = isSelf ? 'CURRENT_SESSION_REVOKED' : 'SESSIONS_REVOKED_FOR_USER';
    try {
        await logEvent(prisma, ctx, {
            action,
            entityType: 'User',
            entityId: effectiveUserId,
            details:
                reach === 'EVERYWHERE'
                    ? `Sessions revoked. New sessionVersion: ${newSessionVersion}`
                    : 'Sessions opened for this workspace revoked. The person has not joined it themselves, ' +
                      'so their other sessions were left alone.',
            detailsJson: { category: 'custom', event: 'unknown', reach },
        });
    } catch { /* audit is best-effort */ }

    return { userId: effectiveUserId, newSessionVersion, reach };
}

// ─── Revoke Other Sessions ──────────────────────────────────────────

/**
 * "Sign Out Other Sessions": revokes every session of the caller's EXCEPT the
 * one making the request, which stays signed in (#4117). It used to bump
 * `sessionVersion`, which revoked the current session too and sent the caller
 * to the sign-in page under a button that promised the opposite.
 *
 * `currentSessionId` is the request JWT's `userSessionId`. When it names no
 * live session of the caller's, the others cannot be told apart from this
 * one, so everything is revoked — the fail direction that still signs out a
 * stolen session — and `currentSessionKept` says so.
 */
export async function revokeOtherSessions(
    ctx: RequestContext,
    currentSessionId: string | null,
): Promise<OtherSessionsRevocationResult> {
    assertActingAsPerson(ctx, 'Signing out your other sessions');
    const kept = await liveOwnSession(ctx.userId, currentSessionId);
    const now = new Date();

    if (!kept) {
        const [, rows] = await prisma.$transaction(
            revokeEverySession([ctx.userId], 'user:sign-out-all', now),
        );
        const sessionsRevoked = rows.count;
        await announceSessionsRevoked([ctx.userId]);
        try {
            await logEvent(prisma, ctx, {
                action: 'CURRENT_SESSION_REVOKED',
                entityType: 'User',
                entityId: ctx.userId,
                details:
                    'Sign out other sessions: the current session could not be identified, ' +
                    'so every session was revoked, this one included.',
                detailsJson: {
                    category: 'access',
                    operation: 'sessions_revoked',
                    detail: 'CURRENT_SESSION_NOT_IDENTIFIED',
                },
            });
        } catch { /* audit is best-effort */ }
        return { userId: ctx.userId, currentSessionKept: false, sessionsRevoked };
    }

    const rows = await revokeSessionsExcept(ctx.userId, kept, 'user:sign-out-others', now);
    await announceSessionsRevoked([ctx.userId]);
    try {
        await logEvent(prisma, ctx, {
            action: 'OTHER_SESSIONS_REVOKED',
            entityType: 'User',
            entityId: ctx.userId,
            details: `Signed out ${rows.count} other session(s); the current session was kept.`,
            detailsJson: {
                category: 'access',
                operation: 'other_sessions_revoked',
                detail: `${rows.count} session(s) revoked`,
            },
        });
    } catch { /* audit is best-effort */ }

    return { userId: ctx.userId, currentSessionKept: true, sessionsRevoked: rows.count };
}

// ─── Revoke All Tenant Sessions ─────────────────────────────────────

/**
 * Revokes every session of this tenant's ACTIVE members (#4117, owner
 * decision). ADMIN-only. Useful after a security incident.
 *
 * - A session belongs to the PERSON, so each member is signed out of every
 *   workspace they belong to, not only this one. The confirm dialog says so.
 *   A member this workspace may not reach that far is signed out of it alone,
 *   and counted in `usersLimitedToThisWorkspace`.
 * - DEACTIVATED, REMOVED and INVITED members are left alone: they cannot open
 *   this workspace, and revoking their sessions would only sign them out of
 *   the other workspaces they still work in.
 * - The caller's current session is kept, as with "Sign Out Other Sessions";
 *   their other sessions are revoked. When the current session cannot be
 *   identified the caller is signed out with everyone else.
 */
export async function revokeAllTenantSessions(
    ctx: RequestContext,
    currentSessionId: string | null,
): Promise<BulkRevocationResult> {
    if (!ctx.permissions.canAdmin) {
        throw forbidden('Only admins can revoke all tenant sessions');
    }

    const memberships = await prisma.tenantMembership.findMany({
        where: { tenantId: ctx.tenantId, status: 'ACTIVE' },
        select: { userId: true },
    });
    const memberIds = memberships.map((m) => m.userId);

    if (memberIds.length === 0) {
        return { usersAffected: 0, usersLimitedToThisWorkspace: 0, currentSessionKept: true };
    }

    const callerIsMember = memberIds.includes(ctx.userId);
    const kept = callerIsMember ? await liveOwnSession(ctx.userId, currentSessionId) : null;
    const everyone = kept ? memberIds.filter((id) => id !== ctx.userId) : memberIds;
    // The caller signing themselves out reaches all of their own sessions.
    const { thisWorkspace } = await splitByReach(
        ctx.tenantId,
        everyone.filter((id) => id !== ctx.userId),
    );
    const limited = new Set(thisWorkspace);
    const everywhere = everyone.filter((id) => !limited.has(id));
    const reason = `admin:revoke-all:${ctx.userId}`;
    const now = new Date();

    await prisma.$transaction([
        ...(everywhere.length > 0 ? revokeEverySession(everywhere, reason, now) : []),
        ...(thisWorkspace.length > 0 ? [revokeSessionsOpenedFor(ctx.tenantId, thisWorkspace, reason, now)] : []),
        ...(kept ? [revokeSessionsExcept(ctx.userId, kept, reason, now)] : []),
    ]);

    await announceSessionsRevoked(kept ? [...everyone, ctx.userId] : everyone);
    await announceSignedOutEverywhere(memberIds, ctx.tenantId);

    const usersAffected = everyone.length + (kept ? 1 : 0);

    // Audit
    try {
        await logEvent(prisma, ctx, {
            action: 'ALL_TENANT_SESSIONS_REVOKED',
            entityType: 'Tenant',
            entityId: ctx.tenantId,
            details:
                `Revoked sessions for ${usersAffected} active members` +
                (limited.size > 0 ? `, ${limited.size} of them for this workspace only` : '') +
                (kept ? '; the current session was kept.' : '.'),
            detailsJson: {
                category: 'access',
                operation: 'all_tenant_sessions_revoked',
                detail: 'ALL_TENANT_SESSIONS_REVOKED',
                usersLimitedToThisWorkspace: limited.size,
            },
        });
    } catch { /* audit is best-effort */ }

    // FALSE only when the caller was signed out with everyone else: a caller
    // who is not an ACTIVE member here was not revoked at all.
    return {
        usersAffected,
        usersLimitedToThisWorkspace: limited.size,
        currentSessionKept: kept !== null || !callerIsMember,
    };
}

// ─── Get Session Version ────────────────────────────────────────────

/**
 * Returns the current sessionVersion for a user.
 * Used by the auth.ts JWT callback to check for forced reauth.
 */
export async function getUserSessionVersion(
    userId: string,
): Promise<number> {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { sessionVersion: true },
    });

    return user?.sessionVersion ?? 0;
}
