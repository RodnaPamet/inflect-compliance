/**
 * What a session still owes a code for, read off its own claims: no query and
 * no server import, so a route, a layout and the session mapper share one rule.
 *
 * `mfaPending` is the PRIMARY workspace's flag and holds the whole session;
 * `mfaPendingTenantIds` names every other workspace still waiting. Both are set
 * at sign-in and cleared only by a challenge this session passed
 * (`src/lib/auth/workspace-mfa.ts`).
 */
export interface SessionMfaClaims {
    /** The primary workspace. */
    tenantId?: string | null;
    memberships?: ReadonlyArray<{ slug: string; tenantId: string }> | null;
    mfaPending?: boolean | null;
    mfaPendingTenantIds?: readonly string[] | null;
}

/** Whether any workspace in the session's claim still waits for its code. */
export function sessionOwesAnyCode(claims: SessionMfaClaims): boolean {
    return claims.mfaPending === true || (claims.mfaPendingTenantIds ?? []).length > 0;
}

/**
 * The workspace whose challenge the session has to pass next: the primary's
 * while it is pending, because it holds everything, then the first other one.
 * `null` when nothing is owed, or when the claim no longer names the workspace.
 */
export function mfaChallengeSlug(claims: SessionMfaClaims): string | null {
    const memberships = claims.memberships ?? [];
    if (claims.mfaPending === true) {
        return memberships.find((m) => m.tenantId === claims.tenantId)?.slug ?? null;
    }
    const pending = new Set(claims.mfaPendingTenantIds ?? []);
    return memberships.find((m) => pending.has(m.tenantId))?.slug ?? null;
}
