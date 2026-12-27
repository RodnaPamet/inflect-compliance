/**
 * Where a person is sent who may not open a module's page, and how the page they
 * land on knows to tell them why. Pure text, for the edge, the server and the
 * browser alike.
 */

/** `?notice=` on the dashboard, or on the tasks of a workspace that has none: the reader was sent there by a module's own page. */
export const MODULE_CLOSED = 'module-closed';

/** The dashboard, as a person is sent to it who may not open a module's page: it tells them why. */
export function moduleClosedHome(tenantSlug: string): string {
    return `/t/${tenantSlug}/dashboard?notice=${MODULE_CLOSED}`;
}
