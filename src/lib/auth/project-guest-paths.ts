/**
 * Where a guest of a project is sent home to (module map, 8.4f), as a path.
 *
 * Dependency-free on purpose, as `./client-paths`: `guard.ts` imports
 * `next/server`, which cannot load outside a server runtime, so the sign-in
 * destinations read this from here and `guard.ts` re-exports it for the edge. What
 * a guest may open is the module's own list (`@/lib/modules/pm/contract/guest-routes`).
 */
/** The page a refused guest is sent to, and where sign-in lands them. */
export { pmGuestHome as projectGuestHome } from '@/lib/modules/pm/contract/guest-routes';

/**
 * Where a guest is sent when their home itself is not there: the workspace does not
 * hold the module, or its edition has no place for it. Every other page of the
 * workspace refuses them, so sending them to the dashboard, as anybody else, would
 * bounce the two redirects off each other for ever.
 */
export const PROJECT_GUEST_WITHOUT_MODULE = '/no-tenant';
