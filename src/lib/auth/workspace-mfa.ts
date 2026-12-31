/**
 * The MFA policy of every workspace a session can reach, not only its first.
 *
 * Sign-in asked one workspace whether this person owes a code: the session's
 * primary workspace, which is the member's OLDEST membership. So someone who
 * joined a workspace that requires MFA after one that does not was never
 * asked for a code there. The workspace said Required, and its members walked
 * in on a password alone.
 *
 * The primary workspace keeps its existing flag, `mfaPending`, which holds the
 * whole session at the challenge (src/middleware.ts). Every OTHER reachable
 * workspace whose policy asks for a code goes in `mfaPendingTenantIds`. The
 * edge then holds that workspace's own paths, and org paths, until its own
 * challenge is passed (`pendingMfaWorkspaceSlug` in src/lib/auth/guard.ts).
 * A second factor is per workspace, the authenticator app and the passkey
 * alike (`second-factors.ts`), so each workspace's code is its own.
 *
 * A challenge counts for this session only when THIS session passed it: the
 * pass is recorded on the session's own `UserSession` row
 * (`mfaPassedTenantIds`). Comparing the enrolment's `lastChallengeAt` with the
 * token's issue time, as this used to, let any session's pass clear every older
 * session of the same person.
 *
 * A Client always owes a code (Infleqt Audit 2d, owner decisions 2026-12-11):
 * a CLIENT membership reads its workspace's policy as REQUIRED whatever the
 * workspace says, through `effectiveMfaPolicy`, whatever the sign-in method,
 * SSO included. Every reader of the policy asks it. The same holds for a guest of a
 * project (Islestone module 8.4g), who is of another company too.
 */
import type { NextRequest } from 'next/server';
import type { MfaPolicy } from '@prisma/client';
import prisma from '@/lib/prisma';
import { endSharedRead } from '@/lib/db/shared-read';
import { ForbiddenError, forbidden } from '@/lib/errors/types';
import { sessionOwesAnyCode, type SessionMfaClaims } from '@/lib/auth/session-mfa';
import { isRefusedByEntraGate } from '@/lib/auth/entra-gate-scope';
import { membershipsEnforcementAdmits, type SignInMethod } from '@/lib/auth/sso-enforcement';
import { workspacesWithSecondFactor } from './second-factors';

/**
 * The roles whose membership always owes a code, whatever its workspace's policy: the
 * people of other companies. That a project's guest is one of them is the recommended
 * answer to a question the owner has not answered yet, and this is the one place of it.
 */
const ALWAYS_ASKED_ROLES: ReadonlySet<string> = new Set(['CLIENT', 'PROJECT_GUEST']);

/**
 * The policy a membership is held to: its workspace's, except that a Client's
 * and a guest's are always REQUIRED. A workspace's own setting can never lower it.
 */
export function effectiveMfaPolicy(policy: MfaPolicy, membershipRole: string | null | undefined): MfaPolicy {
    return membershipRole && ALWAYS_ASKED_ROLES.has(membershipRole) ? 'REQUIRED' : policy;
}

/**
 * The workspaces in a membership claim that always owe a code: a Client's and a
 * guest's. Read off the claim itself, so sign-in holds them at the challenge
 * even when the policy read fails.
 */
export function alwaysAskedTenantIds(memberships: ReadonlyArray<{ tenantId: string; role: string }> | undefined): string[] {
    return (memberships ?? []).filter((m) => ALWAYS_ASKED_ROLES.has(m.role)).map((m) => m.tenantId);
}

/** Whether a workspace's policy asks this person for a code at sign-in. */
export function policyAsksForCode(policy: MfaPolicy, hasFactor: boolean): boolean {
    if (policy === 'REQUIRED') return true;
    if (policy === 'OPTIONAL') return hasFactor;
    return false;
}

/** The workspaces among `tenantIds` whose policy asks this person for a code. */
export async function workspacesAskingForCode(
    userId: string,
    tenantIds: readonly string[],
): Promise<string[]> {
    if (tenantIds.length === 0) return [];
    const ids = [...tenantIds];
    const [settings, withFactor, memberships] = await Promise.all([
        prisma.tenantSecuritySettings.findMany({
            where: { tenantId: { in: ids } },
            select: { tenantId: true, mfaPolicy: true },
            take: ids.length,
        }),
        workspacesWithSecondFactor(userId, ids),
        // The membership's role: a Client's and a guest's always owe a code.
        prisma.tenantMembership.findMany({
            where: { userId, tenantId: { in: ids } },
            select: { tenantId: true, role: true },
            take: ids.length,
        }),
    ]);
    const policyOf = new Map(settings.map((s) => [s.tenantId, s.mfaPolicy]));
    const roleOf = new Map(memberships.map((m) => [m.tenantId, m.role]));
    return ids.filter((id) =>
        policyAsksForCode(effectiveMfaPolicy(policyOf.get(id) ?? 'DISABLED', roleOf.get(id)), withFactor.has(id)),
    );
}

/**
 * `pending`, minus each workspace whose challenge THIS session passed:
 * the ones its own `UserSession` row lists. No session row, or a row that is
 * not this person's, clears nothing.
 */
export async function workspacesStillAskingForCode(
    userId: string,
    pending: readonly string[],
    userSessionId: string | null | undefined,
): Promise<string[]> {
    if (pending.length === 0) return [];
    const passed = await workspacesPassedBySession(userId, userSessionId);
    return pending.filter((id) => !passed.has(id));
}

/** The workspaces whose MFA challenge the session named by `userSessionId` passed. */
export async function workspacesPassedBySession(
    userId: string,
    userSessionId: string | null | undefined,
): Promise<Set<string>> {
    if (!userSessionId) return new Set();
    const row = await prisma.userSession.findUnique({
        where: { sessionId: userSessionId },
        select: { userId: true, mfaPassedTenantIds: true },
    });
    if (!row || row.userId !== userId) return new Set();
    return new Set(row.mfaPassedTenantIds);
}

/**
 * The MFA state after the session's memberships were re-read: workspaces the
 * session left drop out, and a workspace it gained since sign-in is asked about,
 * as sign-in would have asked.
 *
 * The primary workspace can change on a re-read (the oldest membership was
 * removed, its workspace deleted, or it now enforces SSO). Its pending state
 * moves with it: everything pending before, the old primary included when
 * `primaryPendingBefore`, is one set, and the new primary's flag is read from
 * that set. Before, the new primary was dropped from the set and its own flag
 * was never raised, so a workspace that still wanted a code stopped asking.
 *
 * `pending` never contains `primaryTenantId`; `primaryPending` is its flag.
 */
export async function pendingAfterMembershipRefresh(
    userId: string,
    args: {
        pending: readonly string[];
        before: ReadonlySet<string>;
        after: readonly string[];
        primaryTenantId: string | null | undefined;
        /** The primary before the re-read, and whether it still wanted a code. */
        primaryBefore?: string | null;
        primaryPendingBefore?: boolean;
    },
): Promise<{ pending: string[]; primaryPending: boolean }> {
    const reachable = new Set(args.after);
    const wasPending = new Set(args.pending);
    if (args.primaryPendingBefore && args.primaryBefore) wasPending.add(args.primaryBefore);
    const kept = [...wasPending].filter((id) => reachable.has(id));
    const gained = args.after.filter((id) => !args.before.has(id));
    const asking = await workspacesAskingForCode(userId, gained);
    const all = new Set([...kept, ...asking]);
    const primaryPending = args.primaryTenantId ? all.has(args.primaryTenantId) : false;
    if (args.primaryTenantId) all.delete(args.primaryTenantId);
    return { pending: [...all], primaryPending };
}

/**
 * The workspace a slug names, when this person is an active member of it:
 * the workspace an MFA challenge at that slug's URL verifies a code for.
 */
export async function activeMemberWorkspaceId(userId: string, slug: string): Promise<string | null> {
    const tenant = await prisma.tenant.findUnique({ where: { slug }, select: { id: true } });
    if (!tenant) return null;
    const membership = await prisma.tenantMembership.findUnique({
        where: { tenantId_userId: { tenantId: tenant.id, userId } },
        select: { status: true },
    });
    return membership?.status === 'ACTIVE' ? tenant.id : null;
}

/** The refusal for a workspace that still wants this session's code: the edge's own words. */
export const WORKSPACE_MFA_REQUIRED = 'MFA verification required';

/** Whether `err` is that refusal, so a layout can offer the challenge instead of a 404. */
export function isWorkspaceMfaRefusal(err: unknown): boolean {
    return err instanceof ForbiddenError && err.message === WORKSPACE_MFA_REQUIRED;
}

/**
 * Does this workspace still want an MFA code from this session?
 *
 * While the primary workspace is pending, every workspace does: its flag holds
 * the whole session, here as at the edge.
 *
 * Sign-in asks every workspace in the session's membership claim, and the edge
 * holds the pending ones. The claim is capped (`MAX_JWT_MEMBERSHIPS`), so a
 * workspace past the cap was never asked and the edge cannot hold it: the
 * server tenant gate asks here instead. A workspace in the claim costs no
 * query; one outside it is asked whether it wants a code, and whether this
 * session passed its challenge.
 */
export async function workspaceStillAsksThisSession(args: {
    userId: string;
    tenantId: string;
    /** The primary workspace still wants its code (`mfaPending`). */
    primaryPending: boolean;
    claimedTenantIds: readonly string[];
    pendingTenantIds: readonly string[];
    sessionId: () => Promise<string | null>;
}): Promise<boolean> {
    if (args.primaryPending || args.pendingTenantIds.includes(args.tenantId)) return true;
    if (args.claimedTenantIds.includes(args.tenantId)) return false;
    // Asked at every read of a request that carries several.
    await endSharedRead();
    const asking = await workspacesAskingForCode(args.userId, [args.tenantId]);
    if (asking.length === 0) return false;
    const passed = await workspacesPassedBySession(args.userId, await args.sessionId());
    return !passed.has(args.tenantId);
}

/**
 * Does any workspace the session's claim was cut short of still want its code?
 *
 * For an act on the whole account, which opens every workspace, where
 * `workspaceStillAsksThisSession` is about one. Every ACTIVE membership outside
 * a cut-short claim is read and asked under its own policy, one the claim left
 * out for another reason (it enforces SSO, or its Entra gate refused this
 * sign-in) included. A complete claim costs no query.
 */
export async function workspacesPastTheClaimStillAsk(args: PastTheClaim): Promise<boolean> {
    return (await workspacePastTheClaimStillAsking(args)) !== null;
}

interface PastTheClaim {
    userId: string;
    /** The claim's own mark (`membershipsTruncated`). */
    claimTruncated: boolean | undefined;
    claimedTenantIds: readonly string[];
    sessionId: () => Promise<string | null>;
    /**
     * How the session was opened. Given, a workspace sign-in left out of the
     * claim because it does not admit this session (its own SSO is enforced, or
     * its Entra gate refused) is not asked: the session could never pass there.
     */
    openedBy?: SessionOpening;
}

interface SessionOpening {
    ssoTenantId?: string | null;
    signInMethod?: SignInMethod | null;
    entraGateDeniedTenantIds?: readonly string[] | null;
}

/** The slug of the first workspace, oldest membership first, that `workspacesPastTheClaimStillAsk` finds. */
async function workspacePastTheClaimStillAsking(args: PastTheClaim): Promise<string | null> {
    if (!args.claimTruncated) return null;
    const rows = await prisma.tenantMembership.findMany({
        where: {
            userId: args.userId,
            status: 'ACTIVE',
            tenant: { deletedAt: null },
            tenantId: { notIn: [...args.claimedTenantIds] },
        },
        orderBy: { createdAt: 'asc' },
        select: { tenantId: true, role: true, tenant: { select: { slug: true } } },
    });
    const { openedBy } = args;
    const reachable = openedBy
        ? await membershipsEnforcementAdmits(
              { userId: args.userId, ...openedBy },
              rows.filter((m) => !isRefusedByEntraGate(openedBy.entraGateDeniedTenantIds, m.tenantId)),
          )
        : rows;
    const asking = await workspacesAskingForCode(args.userId, reachable.map((m) => m.tenantId));
    if (asking.length === 0) return null;
    const still = new Set(await workspacesStillAskingForCode(args.userId, asking, await args.sessionId()));
    return reachable.find((m) => still.has(m.tenantId))?.tenant.slug ?? null;
}

/** What an organization gate reads off a session, API or page. */
export type OrganizationMfaClaims = SessionMfaClaims & SessionOpening & { membershipsTruncated?: boolean };

/**
 * Refuse an organization to a session that still owes ANY of its workspaces a
 * code: an organization reads across all of them. The claim answers first; the
 * workspaces past a cut-short claim are then asked in the database.
 *
 * `req` is the API request; a page has none, and its session is read from the
 * cookies. A page's refusal names the workspace past the claim whose challenge
 * is owed (`challengeSlugOf`), because its claim cannot.
 */
export async function assertOrganizationMfaSatisfied(
    userId: string,
    claims: OrganizationMfaClaims & { membershipTenantIds?: readonly string[] },
    req?: NextRequest,
): Promise<void> {
    if (sessionOwesAnyCode(claims)) throw forbidden(WORKSPACE_MFA_REQUIRED);
    const slug = await workspacePastTheClaimStillAsking({
        userId,
        claimTruncated: claims.membershipsTruncated,
        claimedTenantIds: claims.membershipTenantIds ?? (claims.memberships ?? []).map((m) => m.tenantId),
        openedBy: claims,
        sessionId: async () => {
            const { currentSessionIdOf, currentSessionIdFromCookies } = await import('@/lib/security/session-tracker');
            return req ? currentSessionIdOf(req) : currentSessionIdFromCookies();
        },
    });
    if (slug === null) return;
    throw forbidden(WORKSPACE_MFA_REQUIRED, req ? undefined : { challengeSlug: slug });
}

/** The workspace a page's organization refusal names, when the claim does not name it. */
export function challengeSlugOf(err: unknown): string | null {
    if (!isWorkspaceMfaRefusal(err)) return null;
    const details = (err as ForbiddenError).details;
    if (typeof details !== 'object' || details === null || !('challengeSlug' in details)) return null;
    return typeof details.challengeSlug === 'string' ? details.challengeSlug : null;
}
