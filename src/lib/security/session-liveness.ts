/**
 * Is a sign-in session still live? (Islestone module A25; Islestone's
 * `src/lib/security/session-liveness.ts`, sub-phase 4.1b, same licensor.)
 *
 * The collaboration server holds a person's connection open for as long as
 * their editor is open, so it cannot rely on the session cookie: every
 * authentication and every token refresh asks this against the claims of the
 * token the app minted. A session is live when:
 *
 *   - its `UserSession` row exists, belongs to the person, is not revoked and
 *     has not expired (`verifyAndTouchSession` refuses the same);
 *   - the person's `sessionVersion` has not moved past the one the session
 *     was minted with (the jwt callback's own comparison, `src/auth.ts`).
 *
 * Read-only: unlike `verifyAndTouchSession` it never stamps a row, so a page
 * kept open does not keep a session "active". Kept apart from
 * `session-tracker.ts`, which loads `next-auth/jwt` and the app's `env`, for
 * a process that has neither. Fails CLOSED: a database error is the caller's
 * to handle, never a "live". Server-only.
 */
import { prisma } from '@/lib/prisma';

export interface SessionClaims {
    userId: string;
    userSessionId: string;
    sessionVersion: number;
}

export async function sessionIsLive(claims: SessionClaims, now: Date = new Date()): Promise<boolean> {
    const [user, session] = await Promise.all([
        prisma.user.findUnique({ where: { id: claims.userId }, select: { sessionVersion: true } }),
        prisma.userSession.findUnique({
            where: { sessionId: claims.userSessionId },
            select: { userId: true, revokedAt: true, expiresAt: true },
        }),
    ]);
    if (!user || user.sessionVersion > claims.sessionVersion) return false;
    if (!session || session.userId !== claims.userId || session.revokedAt) return false;
    return session.expiresAt.getTime() > now.getTime();
}
