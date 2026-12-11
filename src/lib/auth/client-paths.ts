/**
 * The Client's namespace (Infleqt Audit 2a, #6231), as paths.
 *
 * Dependency-free on purpose, as `./external-audit-paths`: `guard.ts` imports
 * `next/server`, which cannot load outside a server runtime, so the sign-in
 * destinations read these from here and `guard.ts` re-exports them for the edge.
 */

/**
 * The only tenant paths the edge admits a `CLIENT` to, as tenant templates,
 * GET or HEAD only in deploy 1 (see `checkClientAccess` in `./guard`). Phase 3
 * builds the pages and the writes in them.
 */
export const CLIENT_PATH_PREFIXES: readonly string[] = ['/t/[slug]/client', '/api/t/[slug]/client'];

/** The page a refused Client is sent to, and where sign-in lands it. */
export function clientHome(tenantSlug: string): string {
    return `/t/${tenantSlug}/client`;
}
