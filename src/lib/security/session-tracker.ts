/**
 * Epic C.3 — operational session-tracking helpers.
 *
 * Couples the stateless JWT model with the stateful `UserSession`
 * table so the server can:
 *
 *   - List every active session for an admin or for the user themselves.
 *   - Revoke a specific session (this device, this device only) without
 *     dragging every other browser the user is signed in on.
 *   - Surface "last active" timestamps and IP / user-agent on the
 *     security-settings UI.
 *
 * The flow:
 *
 *   1. NextAuth's `jwt` callback mints a token. On the FIRST mint
 *      (`if (account && user)`), call `recordNewSession`. It inserts
 *      a `UserSession` row, returns a stable `sessionId`, and the
 *      JWT callback embeds that id on the token.
 *
 *   2. On EVERY subsequent request, the same callback calls
 *      `verifyAndTouchSession(sessionId)`. The helper:
 *        - returns `{ revoked: true }` if the row's `revokedAt` is
 *          set. The JWT callback then THROWS `SessionRevokedError`
 *          (`src/lib/auth/session-revoked.ts`), so NextAuth treats the
 *          session as invalid and every server gate refuses it. It
 *          never returns the token with an error flag: that pattern
 *          signed nobody out, because nothing read the flag;
 *        - otherwise touches `lastActiveAt`, throttled to once every 5
 *          minutes so we don't write on every middleware request.
 *
 *   3. Admin / self UI calls `revokeSessionById` to mark ONE row
 *      revoked. It stamps only that row — it does NOT bump
 *      `User.sessionVersion`. A caller that must sign out every session
 *      of a user (Revoke All, per-user revocation) bumps the version
 *      itself, as the coarse backstop for a token whose row was never
 *      written.
 *
 * IP / UA capture is best-effort: NextAuth callbacks don't get the
 * request object directly, so we pull headers via `next/headers` and
 * fall back to `null` when the helper isn't available (e.g. during a
 * CLI-driven flow). Missing telemetry is preferable to a sign-in
 * failure.
 */

import { randomBytes } from 'node:crypto';
import type { NextRequest } from 'next/server';

import { env } from '@/env';
import { announceSessionsRevoked } from '@/lib/modules/access-changes';
import { prisma } from '@/lib/prisma';
import { logger } from '@/lib/observability/logger';
import { recordSessionPolicyResolution } from '@/lib/observability/metrics';

// ─── Header capture ─────────────────────────────────────────────────

/**
 * Best-effort IP extraction. Walks the proxy chain in priority order:
 *
 *   1. `x-forwarded-for` (left-most entry — the original client).
 *   2. `x-real-ip`.
 *   3. `cf-connecting-ip` (Cloudflare).
 *
 * Drops to `null` if no header is present so the caller doesn't ship
 * partial / made-up data to the audit log.
 */
function pickIp(headers: Headers | null): string | null {
    if (!headers) return null;
    const fwd = headers.get('x-forwarded-for');
    if (fwd) {
        const first = fwd.split(',')[0]?.trim();
        if (first) return first;
    }
    return (
        headers.get('x-real-ip') ||
        headers.get('cf-connecting-ip') ||
        null
    );
}

function pickUserAgent(headers: Headers | null): string | null {
    if (!headers) return null;
    const ua = headers.get('user-agent');
    if (!ua) return null;
    // Bound row size — pathological UAs from synthetic traffic can run
    // into the kilobytes.
    return ua.length > 512 ? ua.slice(0, 512) : ua;
}

/**
 * Read the current request headers via `next/headers` if available.
 * Returns `null` when called outside a request context (rare; e.g.
 * unit tests that don't mock `next/headers`).
 */
async function readRequestHeaders(): Promise<Headers | null> {
    try {
        const mod = await import('next/headers');
        // GAP-05 — Next 15 made `headers()` async. The function returns
        // `Promise<ReadonlyHeaders>`; we await it before casting.
        const h = await mod.headers();
        return h as unknown as Headers;
    } catch {
        return null;
    }
}

// ─── Session id minting ────────────────────────────────────────────

/**
 * 128-bit random session id, hex-encoded. Cuid would also work but
 * crypto-random gives us better entropy and removes any worry about
 * the cuid prefix leaking machine identifiers.
 */
function mintSessionId(): string {
    return randomBytes(16).toString('hex');
}

// ─── Public API ─────────────────────────────────────────────────────

export interface RecordSessionInput {
    userId: string;
    tenantId: string | null;
    /** Token expiry pulled from NextAuth's session config. */
    expiresAt: Date;
}

export interface RecordedSession {
    sessionId: string;
    rowId: string;
}

/**
 * Resolve the tenant's session policy, with one retry and loud observability.
 *
 * Returns the tenant's configured caps, or the permissive defaults when the
 * tenant genuinely has no settings row. Those two outcomes are NOT the same as
 * a read failure, and the third case is what this helper exists to make
 * visible: on failure the caller proceeds uncapped, but an ERROR log and a
 * `session.policy.resolution` counter are emitted so the lapse is alertable
 * rather than invisible.
 */
async function readTenantSessionPolicy(tenantId: string): Promise<{
    sessionMaxAgeMinutes: number | null;
    maxConcurrentSessions: number | null;
}> {
    const attempt = () =>
        prisma.tenantSecuritySettings.findUnique({
            where: { tenantId },
            select: { sessionMaxAgeMinutes: true, maxConcurrentSessions: true },
        });

    for (let i = 0; i < 2; i++) {
        try {
            const settings = await attempt();
            recordSessionPolicyResolution({ outcome: 'ok' });
            return {
                sessionMaxAgeMinutes: settings?.sessionMaxAgeMinutes ?? null,
                maxConcurrentSessions: settings?.maxConcurrentSessions ?? null,
            };
        } catch (err) {
            if (i === 0) continue; // transient blip — one retry
            logger.error(
                'session-tracker: could not resolve tenant session policy; ' +
                    'proceeding WITHOUT the concurrent-session cap or lifetime cap',
                {
                    component: 'session-tracker',
                    tenantId,
                    error: err instanceof Error ? err.message : String(err),
                },
            );
            recordSessionPolicyResolution({ outcome: 'failed' });
        }
    }

    return { sessionMaxAgeMinutes: null, maxConcurrentSessions: null };
}

/**
 * Insert a UserSession row for a freshly minted JWT. Best-effort: a
 * DB failure must NOT break the sign-in flow, so any error logs to
 * stderr and returns a row-less placeholder. Subsequent calls to
 * `verifyAndTouchSession` will see `revoked: false` in that case
 * (no row → no revocation), preserving the previous behaviour.
 *
 * Tenant policy enforcement (Epic C.3 hardening pass):
 *
 *   - `sessionMaxAgeMinutes`: when set, caps the row's `expiresAt`
 *     to `min(input.expiresAt, now + maxAgeMinutes)`. The JWT cookie
 *     itself still uses NextAuth's default lifetime, but the per-row
 *     expiry is what `verifyAndTouchSession` enforces — so even a
 *     long-lived cookie gets short-circuited at the application
 *     layer.
 *
 *   - `maxConcurrentSessions`: when set and the user already has at
 *     least N active sessions, the OLDEST (by `lastActiveAt` ASC) is
 *     revoked with reason `policy:concurrent-limit` to make room.
 *     Eviction is preferred over deny because a stolen device cannot
 *     keep the legitimate user locked out — they sign in, their old
 *     hijacked session is killed.
 *
 * Both reads are best-effort: if the security-settings lookup fails
 * we proceed with the legacy unlimited behaviour rather than block
 * the sign-in — but that lapse is now logged at ERROR and counted on
 * `session.policy.resolution`, so a control that stops applying is
 * alertable instead of silent. See `readTenantSessionPolicy`.
 */
export async function recordNewSession(
    input: RecordSessionInput,
): Promise<RecordedSession> {
    const sessionId = mintSessionId();
    const headers = await readRequestHeaders();

    // ── Resolve tenant security policy ──
    let maxAgeMinutes: number | null = null;
    let maxConcurrent: number | null = null;
    if (input.tenantId) {
        // ── Fail-OPEN, but never fail-SILENT ────────────────────────────
        //
        // If this read fails we cannot know the tenant's policy, and the
        // fallback (`null` / `null`) means UNLIMITED concurrent sessions and
        // the NextAuth default lifetime — i.e. two security controls quietly
        // stop applying.
        //
        // Staying non-blocking is deliberate and matches the rest of this
        // function (eviction failure and the row insert below both degrade
        // rather than deny — "never block sign-in"). Failing closed here would
        // turn a transient database blip into a tenant-wide sign-in outage,
        // which is the worse trade for most operators.
        //
        // What was NOT acceptable is that this was the ONE handler in the file
        // that swallowed in total silence — no log, no metric — so a control
        // could lapse for hours with nothing to notice it. It is now:
        //   • retried once, since the stated concern is a TRANSIENT blip and a
        //     single retry removes most of the window;
        //   • logged at ERROR (not warn — a security control is not applying);
        //   • counted on `session.policy.resolution` so it is alertable.
        const settings = await readTenantSessionPolicy(input.tenantId);
        maxAgeMinutes = settings.sessionMaxAgeMinutes;
        maxConcurrent = settings.maxConcurrentSessions;
    }

    // ── Cap expiry to the tenant policy ──
    let effectiveExpiry = input.expiresAt;
    if (maxAgeMinutes && maxAgeMinutes > 0) {
        const policyCap = new Date(Date.now() + maxAgeMinutes * 60 * 1000);
        if (policyCap < effectiveExpiry) {
            effectiveExpiry = policyCap;
        }
    }

    // ── Evict oldest session(s) if at the concurrent-session cap ──
    if (maxConcurrent && maxConcurrent > 0) {
        try {
            await evictOldestSessionsToFit({
                userId: input.userId,
                cap: maxConcurrent,
            });
        } catch (err) {
            logger.warn('session-tracker: eviction failed', {
                component: 'session-tracker',
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }

    try {
        const row = await prisma.userSession.create({
            data: {
                sessionId,
                userId: input.userId,
                tenantId: input.tenantId,
                ipAddress: pickIp(headers),
                userAgent: pickUserAgent(headers),
                expiresAt: effectiveExpiry,
            },
            select: { id: true },
        });
        return { sessionId, rowId: row.id };
    } catch (err) {
        // Telemetry surface — failed inserts are observable but never
        // block sign-in.
        logger.warn('session-tracker: failed to record session', {
            component: 'session-tracker',
            error: err instanceof Error ? err.message : String(err),
        });
        return { sessionId, rowId: '' };
    }
}

/**
 * If the user is already at or above the concurrent-session cap,
 * revoke their oldest sessions (by `lastActiveAt` ASC) until they
 * drop one BELOW the cap — leaving room for the brand-new session
 * the caller is about to insert.
 *
 * "Oldest by lastActiveAt" — not by createdAt — so a user who keeps
 * one device idle and signs in actively from many others doesn't
 * keep the idle one alive forever.
 *
 * Returns the number of sessions evicted (0 when under cap).
 */
async function evictOldestSessionsToFit(args: {
    userId: string;
    cap: number;
}): Promise<number> {
    const active = await prisma.userSession.findMany({
        where: {
            userId: args.userId,
            revokedAt: null,
            expiresAt: { gt: new Date() },
        },
        orderBy: { lastActiveAt: 'asc' },
        select: { id: true },
    });
    // We're about to insert one more, so anything > cap-1 must go.
    const target = Math.max(0, args.cap - 1);
    const toEvict = active.length > target
        ? active.slice(0, active.length - target)
        : [];
    if (toEvict.length === 0) return 0;

    await prisma.userSession.updateMany({
        where: { id: { in: toEvict.map((r) => r.id) } },
        data: {
            revokedAt: new Date(),
            revokedReason: 'policy:concurrent-limit',
        },
    });
    return toEvict.length;
}

export interface VerifyResult {
    revoked: boolean;
    /** Non-null when we actually found the row. */
    rowId: string | null;
    /**
     * True only when this call actually stamped `lastActiveAt`, i.e. at least
     * `TOUCH_INTERVAL_MS` had elapsed since the last touch (#5246).
     *
     * It exists because it is the only 5-minute cadence on this path that
     * SURVIVES a request. The jwt callback used to throttle its
     * membership-claims re-read on `token.sessionVersionCheckedAt`, but in the
     * App Router the re-signed cookie is never written back, so that timestamp
     * persisted exactly once — at sign-in, where the cookie IS written. After
     * five minutes every server request re-ran the full claims read: a joined
     * user+memberships+orgs query plus a `tenantsEnforcingSso` query, on every
     * page render, for the life of the session.
     *
     * `lastActiveAt` is already read here on every pass and written at most
     * once per interval, so reporting whether that write happened hands the
     * caller a persisted throttle for free — no new column, no extra query.
     *
     * False when there is no row, when the session is revoked or expired, and
     * on any error: the caller must treat it as "no persisted signal" and fall
     * back to its own timing rather than skipping the work for ever.
     */
    touched: boolean;
}

const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Look up a session by id and report whether it's been revoked. Also
 * bumps `lastActiveAt` if at least `TOUCH_INTERVAL_MS` have elapsed
 * since the last touch — keeps writes bounded to once-per-5-min per
 * session even under high request volume.
 *
 * If no row exists for the id (e.g. a token minted before this code
 * shipped), return `revoked: false` so we don't lock legacy users out.
 */
export async function verifyAndTouchSession(
    sessionId: string,
): Promise<VerifyResult> {
    try {
        const row = await prisma.userSession.findUnique({
            where: { sessionId },
            select: {
                id: true,
                revokedAt: true,
                lastActiveAt: true,
                expiresAt: true,
            },
        });
        if (!row) return { revoked: false, rowId: null, touched: false };
        if (row.revokedAt) return { revoked: true, rowId: row.id, touched: false };

        const now = Date.now();
        // Treat expiry as implicit revocation. We also stamp `revokedAt`
        // so admin listings stop showing the row immediately and so the
        // audit story is consistent ("expired" appears in revokedReason
        // rather than the row mysteriously disappearing).
        if (row.expiresAt.getTime() <= now) {
            try {
                await prisma.userSession.update({
                    where: { id: row.id },
                    data: {
                        revokedAt: new Date(now),
                        revokedReason: 'policy:expired',
                    },
                });
            } catch {
                // If the bookkeeping write fails we still report
                // revoked — the JWT callback should still force re-auth.
            }
            return { revoked: true, rowId: row.id, touched: false };
        }

        const lastTouchMs = row.lastActiveAt.getTime();
        let touched = false;
        if (now - lastTouchMs >= TOUCH_INTERVAL_MS) {
            await prisma.userSession.update({
                where: { id: row.id },
                data: { lastActiveAt: new Date(now) },
            });
            // Set only AFTER the write committed, so a failed update reports no
            // signal rather than a cadence that did not actually persist.
            touched = true;
        }
        return { revoked: false, rowId: row.id, touched };
    } catch (err) {
        logger.warn('session-tracker: verify/touch failed', {
            component: 'session-tracker',
            error: err instanceof Error ? err.message : String(err),
        });
        return { revoked: false, rowId: null, touched: false };
    }
}

export interface RevokeResult {
    /** True iff a non-revoked row existed and was just marked. */
    revoked: boolean;
    /** The sessionId we revoked, for audit + UI confirmation. */
    sessionId: string | null;
    userId: string | null;
}

/**
 * Is this session still signed in? The read half of `verifyAndTouchSession`,
 * for a caller that asks about a session nobody is using at that moment: it
 * neither moves `lastActiveAt` nor stamps an expiry, and a failed read THROWS
 * so the caller decides what not knowing means. A missing row is a token
 * minted without one, which that function admits too.
 */
export async function isSessionLive(sessionId: string): Promise<boolean> {
    const row = await prisma.userSession.findUnique({
        where: { sessionId },
        select: { revokedAt: true, expiresAt: true },
    });
    return !row || (row.revokedAt === null && row.expiresAt.getTime() > Date.now());
}

/** What a session JWT says about the session it was minted for. */
export interface SessionClaims {
    /** `userSessionId`, or `null` for a token minted without a row. */
    sessionId: string | null;
    /** `User.sessionVersion` when the token was minted, or `null` on a token that predates it. */
    sessionVersion: number | null;
}

/**
 * The claims of the session JWT this request carries, or `null` when there is
 * none: no cookie, or an API key.
 *
 * Read with `getToken`, which verifies the cookie the way the edge middleware
 * does; the claims are server-minted at sign-in and never taken from the
 * request body.
 */
export async function currentSessionClaimsOf(req: NextRequest): Promise<SessionClaims | null> {
    try {
        const { getToken } = await import('next-auth/jwt');
        const token = await getToken({ req, secret: env.AUTH_SECRET });
        if (!token) return null;
        const id = token.userSessionId;
        return {
            sessionId: typeof id === 'string' && id !== '' ? id : null,
            sessionVersion: typeof token.sessionVersion === 'number' ? token.sessionVersion : null,
        };
    } catch {
        return null;
    }
}

/**
 * The `userSessionId` of the session JWT this request carries, or `null` when
 * there is none — no cookie, an API key, or a token minted without a row.
 * Callers still check the row is the caller's own and live before trusting it
 * to name "this session" (`session-security.ts`).
 */
export async function currentSessionIdOf(req: NextRequest): Promise<string | null> {
    return (await currentSessionClaimsOf(req))?.sessionId ?? null;
}

/**
 * The sign-in session of `userId`'s request, with the `sessionVersion` it was
 * minted with, or `null` when there is none to name (no cookie, an API key, a
 * token minted without a row). What a short-lived credential bound to the
 * session carries, so the process that takes it can ask `sessionIsLive`
 * (`./session-liveness.ts`) without the cookie (Islestone module A25). A token
 * that predates `sessionVersion` is bound to the person's present one.
 */
export async function boundSessionOf(req: NextRequest, userId: string): Promise<{ userSessionId: string; sessionVersion: number } | null> {
    const claims = await currentSessionClaimsOf(req);
    if (!claims?.sessionId) return null;
    if (claims.sessionVersion !== null) return { userSessionId: claims.sessionId, sessionVersion: claims.sessionVersion };
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { sessionVersion: true } });
    return user ? { userSessionId: claims.sessionId, sessionVersion: user.sessionVersion } : null;
}

/**
 * The same as `currentSessionIdOf`, for a server component that has no
 * request object: the session JWT is read from the request's own cookies.
 */
export async function currentSessionIdFromCookies(): Promise<string | null> {
    try {
        const { cookies, headers } = await import('next/headers');
        const { getToken } = await import('next-auth/jwt');
        const jar = await cookies();
        const hdrs = await headers();
        const req = {
            cookies: Object.fromEntries(jar.getAll().map((c) => [c.name, c.value])),
            headers: Object.fromEntries(hdrs.entries()),
        };
        const token = await getToken({ req: req as unknown as NextRequest, secret: env.AUTH_SECRET });
        const id = token?.userSessionId;
        return typeof id === 'string' && id !== '' ? id : null;
    } catch {
        return null;
    }
}

/**
 * Tenant-scoped lookup of a session by its `sessionId`. Returns the
 * row only when its `tenantId` matches the calling tenant — the
 * admin sessions DELETE handler uses this to recheck the
 * cross-tenant boundary before revoking. Returning `null` for a
 * row that exists in a different tenant prevents the handler from
 * leaking whether the id exists elsewhere.
 *
 * Lives in this module so route handlers don't need direct Prisma
 * access (enforced by the `no-prisma-in-routes` guardrail).
 */
export async function findOwnTenantSession(args: {
    tenantId: string;
    sessionId: string;
}): Promise<{ id: string; userId: string; revokedAt: Date | null } | null> {
    const row = await prisma.userSession.findUnique({
        where: { sessionId: args.sessionId },
        select: { id: true, tenantId: true, userId: true, revokedAt: true },
    });
    if (!row || row.tenantId !== args.tenantId) return null;
    return { id: row.id, userId: row.userId, revokedAt: row.revokedAt };
}

/**
 * Mark a UserSession row revoked. Caller is responsible for the audit
 * log (the action context — admin vs self vs system — is theirs to
 * know).
 *
 * Stamps ONLY this row's `revokedAt`; it does not touch
 * `User.sessionVersion`. The next JWT pass for that session reads the
 * stamp through `verifyAndTouchSession` and throws `SessionRevokedError`.
 * It returns the affected `userId` so a caller that means to sign out
 * EVERY session of the user can bump `sessionVersion` itself — doing so
 * here would turn a one-device revoke into a sign-out everywhere.
 */
export async function revokeSessionById(input: {
    sessionId: string;
    reason: string;
}): Promise<RevokeResult> {
    const existing = await prisma.userSession.findUnique({
        where: { sessionId: input.sessionId },
        select: { id: true, userId: true, revokedAt: true },
    });
    if (!existing || existing.revokedAt) {
        return {
            revoked: false,
            sessionId: existing ? input.sessionId : null,
            userId: existing?.userId ?? null,
        };
    }
    await prisma.userSession.update({
        where: { id: existing.id },
        data: { revokedAt: new Date(), revokedReason: input.reason },
    });
    await announceSessionsRevoked([existing.userId]);
    return { revoked: true, sessionId: input.sessionId, userId: existing.userId };
}

// ─── Listing helpers (consumed by the admin route) ─────────────────

export interface ActiveSessionView {
    sessionId: string;
    userId: string;
    tenantId: string | null;
    ipAddress: string | null;
    userAgent: string | null;
    createdAt: string;
    expiresAt: string;
    lastActiveAt: string;
}

function toView(row: {
    sessionId: string;
    userId: string;
    tenantId: string | null;
    ipAddress: string | null;
    userAgent: string | null;
    createdAt: Date;
    expiresAt: Date;
    lastActiveAt: Date;
}): ActiveSessionView {
    return {
        sessionId: row.sessionId,
        userId: row.userId,
        tenantId: row.tenantId,
        ipAddress: row.ipAddress,
        userAgent: row.userAgent,
        createdAt: row.createdAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
        lastActiveAt: row.lastActiveAt.toISOString(),
    };
}

/** All non-revoked, non-expired sessions for a single user. */
export async function listActiveSessionsForUser(
    userId: string,
): Promise<ActiveSessionView[]> {
    const rows = await prisma.userSession.findMany({
        where: {
            userId,
            revokedAt: null,
            expiresAt: { gt: new Date() },
        },
        orderBy: { lastActiveAt: 'desc' },
    });
    return rows.map(toView);
}

/** All non-revoked, non-expired sessions across a whole tenant. */
export async function listActiveSessionsForTenant(
    tenantId: string,
): Promise<ActiveSessionView[]> {
    const rows = await prisma.userSession.findMany({
        where: {
            tenantId,
            revokedAt: null,
            expiresAt: { gt: new Date() },
        },
        orderBy: { lastActiveAt: 'desc' },
    });
    return rows.map(toView);
}

/**
 * Sessions for a single user, scoped to the calling tenant. Used by
 * the admin members-page modal to display + revoke a colleague's
 * sessions. Tenant-scoping the lookup means an admin in tenant A
 * cannot see a user's sessions in tenant B even if the user is a
 * member of both.
 */
export async function listActiveSessionsForUserInTenant(args: {
    tenantId: string;
    userId: string;
}): Promise<ActiveSessionView[]> {
    const rows = await prisma.userSession.findMany({
        where: {
            tenantId: args.tenantId,
            userId: args.userId,
            revokedAt: null,
            expiresAt: { gt: new Date() },
        },
        orderBy: { lastActiveAt: 'desc' },
    });
    return rows.map(toView);
}

/**
 * Per-user active-session count, returned as a flat map for cheap
 * use in list views. Empty map when no users have active sessions.
 */
export async function countActiveSessionsForTenantUsers(
    tenantId: string,
): Promise<Record<string, number>> {
    const rows = await prisma.userSession.groupBy({
        by: ['userId'],
        where: {
            tenantId,
            revokedAt: null,
            expiresAt: { gt: new Date() },
        },
        _count: { _all: true },
    });
    const out: Record<string, number> = {};
    for (const r of rows) {
        out[r.userId] = r._count._all;
    }
    return out;
}

/**
 * Each user's latest sign-in, across every session they have had (#5106).
 *
 * The access-review page shows it as "Last sign-in". It used to read
 * `lastActiveAt` from this tenant's live sessions only, and a session is
 * stamped with the person's PRIMARY workspace, so a member who works in this
 * workspace but whose oldest membership is another one read "Never", and so
 * did everybody after a Revoke All. Owner decision (2026-11-13): show the
 * latest sign-in across all sessions, revoked ones included, with no
 * per-workspace stamp. A session row is minted at sign-in, so its `createdAt`
 * is the sign-in.
 *
 * The global client on purpose: `UserSession` RLS shows a tenant only its own
 * rows. The result is one timestamp per user and nothing else, and the caller
 * passes only people it is already entitled to see (the subjects of a review
 * in its own tenant). An empty input reads nothing.
 */
export async function latestSignInByUser(
    userIds: readonly string[],
): Promise<Record<string, Date>> {
    if (userIds.length === 0) return {};
    const rows = await prisma.userSession.groupBy({
        by: ['userId'],
        where: { userId: { in: [...new Set(userIds)] } },
        _max: { createdAt: true },
    });
    const out: Record<string, Date> = {};
    for (const r of rows) {
        if (r._max.createdAt) out[r.userId] = r._max.createdAt;
    }
    return out;
}
