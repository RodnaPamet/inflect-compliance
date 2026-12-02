/**
 * The External auditor's namespace (#6041), as paths.
 *
 * Dependency-free on purpose, like `./redirect-path`: `guard.ts` imports
 * `next/server`, which cannot load outside a server runtime (a jsdom render of
 * the `/tenants` picker failed on it), so the sign-in destinations read these
 * from here and `guard.ts` re-exports them for the edge.
 */

/**
 * The only tenant paths the edge admits an `EXTERNAL_AUDITOR` to, as tenant
 * templates, GET or HEAD only (see `checkExternalAuditorAccess` in `./guard`).
 */
export const EXTERNAL_AUDITOR_PATH_PREFIXES: readonly string[] = [
    '/t/[slug]/external-audit',
    '/api/t/[slug]/external-audit',
];

/** The page a refused External auditor is sent to, and where sign-in lands it. */
export function externalAuditHome(tenantSlug: string): string {
    return `/t/${tenantSlug}/external-audit`;
}
