/**
 * The Client's namespace (Infleqt Audit 2a, #6231), as paths.
 *
 * Dependency-free on purpose, as `./external-audit-paths`: `guard.ts` imports
 * `next/server`, which cannot load outside a server runtime, so the sign-in
 * destinations read these from here and `guard.ts` re-exports them for the edge.
 */

/**
 * The only tenant paths the edge admits a `CLIENT` to READ, as tenant
 * templates, GET or HEAD (see `checkClientAccess` in `./guard`).
 */
export const CLIENT_PATH_PREFIXES: readonly string[] = ['/t/[slug]/client', '/api/t/[slug]/client'];

/**
 * The only writes the edge admits a `CLIENT` to (Infleqt Audit 3b, #6237):
 * each a method and an EXACT template, where `*` is one non-empty segment (an
 * id). Nothing else in the namespace takes a write — not a page path (a POST
 * there is a server action), not a sub-path of these. Each route builds its
 * context with `getClientCtx` and asks the request scope on the server; the
 * edge only pre-filters. Pinned by `tests/unit/client-edge-allowlist.test.ts`.
 */
export const CLIENT_WRITE_TEMPLATES: ReadonlyArray<{ method: 'POST' | 'PUT' | 'DELETE'; template: string }> = [
    { method: 'POST', template: '/api/t/[slug]/client/requests/*/files' },
    { method: 'POST', template: '/api/t/[slug]/client/requests/*/links' },
    { method: 'DELETE', template: '/api/t/[slug]/client/requests/*/items/*' },
    // Infleqt Audit 4Um: the adder changes an item's description (decision 153).
    { method: 'POST', template: '/api/t/[slug]/client/requests/*/items/*/description' },
    { method: 'POST', template: '/api/t/[slug]/client/requests/*/submit' },
    { method: 'POST', template: '/api/t/[slug]/client/requests/*/recall' },
    { method: 'POST', template: '/api/t/[slug]/client/requests/*/comments' },
    { method: 'POST', template: '/api/t/[slug]/client/requests/*/colleagues' },
    // Infleqt Audit 3e: marking one of its own bells read.
    { method: 'POST', template: '/api/t/[slug]/client/notifications/*/read' },
    // Infleqt Audit 3e part 2: its own Monday summary switch (decision 76).
    { method: 'POST', template: '/api/t/[slug]/client/notification-settings' },
    // Infleqt Audit 5: a file of any size, sent in pieces to a request asked of
    // them. The PUT takes a part only while files are kept on a local disk.
    { method: 'POST', template: '/api/t/[slug]/client/uploads' },
    { method: 'DELETE', template: '/api/t/[slug]/client/uploads/*' },
    { method: 'POST', template: '/api/t/[slug]/client/uploads/*/parts' },
    { method: 'PUT', template: '/api/t/[slug]/client/uploads/*/parts/*' },
    { method: 'POST', template: '/api/t/[slug]/client/uploads/*/complete' },
];

/** Whether a canonical tenant template matches a write template, segment by segment. */
export function matchesClientWriteTemplate(template: string, pattern: string): boolean {
    const a = template.split('/');
    const b = pattern.split('/');
    if (a.length !== b.length) return false;
    return b.every((seg, i) => (seg === '*' ? a[i] !== '' && a[i] !== '[slug]' : seg === a[i]));
}

/** The page a refused Client is sent to, and where sign-in lands it. */
export function clientHome(tenantSlug: string): string {
    return `/t/${tenantSlug}/client`;
}
