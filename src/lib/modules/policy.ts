/**
 * An organization's module policy mode (Inflect Business P02.1b, decision D2
 * of `docs/inflect-business/module-contracts.md`).
 *
 *   LEGACY    every organization that existed before P02. Its workspaces reach
 *             what their product edition reaches (the whole Compliance product,
 *             or the audit edition's allowlist), plus any module granted.
 *   EXPLICIT  an organization made for CRM or ERP. Its workspaces reach the
 *             Platform surfaces listed here and the modules they hold, and
 *             nothing of GRC or Audit, whatever the edition says.
 *
 * Explicit mode is asked BEFORE the edition: the Compliance edition admits
 * every path, so a CRM-only workspace would otherwise inherit GRC.
 *
 * ═══ THE LISTS ARE ALLOWLISTS, AND THE OWNERSHIP MAP IS THEIR SOURCE ═══
 *
 * Each list names, by first segment (and by second under `admin`, or under a
 * two-segment flat family), the roots `docs/inflect-business/ownership-map.json`
 * gives to PLATFORM. `tests/unit/module-policy.test.ts` holds each list EQUAL
 * to the map's Platform roots, so a new Platform root fails CI until somebody
 * decides it here, and a root the map gives to GRC or Audit can never be
 * listed. A path this file does not list is refused, so a new GRC feature
 * never reaches a CRM-only workspace by accident.
 *
 * Module roots (`crm`, `erp`) are not listed: the module gate (`gate.ts`)
 * decides them first, in every mode, by grant, so this file admits them and
 * leaves the answer to that gate. A module's admin console section
 * (`admin/crm…`, U24, P04.2b) is the same: the module's, decided by that gate.
 *
 * Pure and edge-safe, with no server import: the edge middleware, the context
 * builders and the `(app)` layout ask this one module. It is deliberately not
 * imported by any client component (the shell's bundle has no room for it).
 */
import { GRANTED_MODULE_ROOTS, moduleOfAdminSection } from './gate';

export const MODULE_POLICY_MODES = ['LEGACY', 'EXPLICIT'] as const;
export type ModulePolicyMode = (typeof MODULE_POLICY_MODES)[number];

/**
 * A stored or claimed value as a mode. No organization (null, undefined) is
 * `LEGACY`: a workspace with no organization is the product as it has always
 * been. Any other value this build does not know is read as `EXPLICIT`, the
 * narrower mode, so an unknown value never widens what is reachable.
 */
export function coerceModulePolicy(value: unknown): ModulePolicyMode {
    if (value === null || value === undefined || value === 'LEGACY') return 'LEGACY';
    return 'EXPLICIT';
}

/** Tenant page roots (`/t/[slug]/<root>`) an explicit workspace reaches. */
export const EXPLICIT_PAGE_ROOTS: readonly string[] = [
    'admin',
    'agent-proposals',
    'agent-runs',
    'auth',
    'calendar',
    'notifications',
    'security',
    'tasks',
];

/**
 * Pages an explicit workspace reaches under a root that is otherwise GRC's, by
 * their first two segments, each with everything below it: the map's
 * `routeOverrides`. The review queue of agents' proposals and an agent's runs
 * serve every module, and live under the register's root since they moved there
 * from `/agent-proposals` and `/agent-runs`. The register itself stays refused.
 */
export const EXPLICIT_PAGE_FAMILIES: Readonly<Record<string, readonly string[]>> = {
    agents: ['proposals', 'runs'],
};

/** Admin page sections (`/t/[slug]/admin/<section>`) an explicit workspace reaches. */
export const EXPLICIT_ADMIN_PAGE_ROOTS: readonly string[] = [
    'agent-builder',
    'ai-features',
    'api-keys',
    'audit-log',
    'billing',
    'dsar-requests',
    'entra',
    'integrations',
    'members',
    'modules',
    'notifications',
    'privacy',
    'rbac',
    'roles',
    'scim',
    'security',
    'sso',
];

/** Tenant API roots (`/api/t/[slug]/<root>`) an explicit workspace reaches; `admin` by its sections. */
export const EXPLICIT_API_ROOTS: readonly string[] = [
    'admin',
    'agent-proposals',
    'agent-runs',
    'assistant',
    'audit-log',
    'automation',
    'billing',
    'calendar',
    'content-translations',
    'files',
    'integrations',
    'notification-settings',
    'notifications',
    'search',
    'security',
    'sso',
    'tasks',
    'users',
];

/** Admin API sections (`/api/t/[slug]/admin/<section>`) an explicit workspace reaches. */
export const EXPLICIT_ADMIN_API_ROOTS: readonly string[] = [
    'agent-365-telemetry',
    'agent-builder',
    'agent-driver',
    'ai-features',
    'api-keys',
    'av-rescan',
    'calendar',
    'code-execution',
    'device-tokens',
    'dsar-requests',
    'entra-entitlement',
    'files',
    'flue-wiring',
    'hosted-managed-agents',
    'integrations',
    'invites',
    'key-rotation',
    'managed-agents',
    'members',
    'module-agent-usage',
    'module-exports',
    'process-canvas-module',
    'roles',
    'rotate-dek',
    'scim',
    'security-settings',
    'sessions',
    'settings',
    'tenant-dek-rotation',
    'workspace-language',
];

/**
 * Flat API roots (`/api/<root>`, the routes `getLegacyCtx` serves) an explicit
 * workspace reaches. A root in `EXPLICIT_FLAT_API_FAMILIES` is read by its
 * first two segments instead, as the ownership map keys it.
 */
export const EXPLICIT_FLAT_API_ROOTS: readonly string[] = [
    'account',
    'admin',
    'audit-log',
    'auth',
    'csp-report',
    'docs',
    'evals',
    'health',
    'invites',
    'livez',
    'notifications',
    'org',
    'readyz',
    'scim',
    'security',
    'staging',
    'storage',
    'stripe',
    'tasks',
    'telemetry',
    'webhooks',
];

/** Flat roots whose routes the map owns by two segments, and the pairs an explicit workspace reaches. */
export const EXPLICIT_FLAT_API_FAMILIES: Readonly<Record<string, readonly string[]>> = {
    integrations: ['calendar', 'webhooks'],
};

/**
 * A module's own signed-in API paths outside the workspace's tree, whole. Each
 * is admitted HERE because it is not this gate's question, as a module root is
 * not: the route names its workspace itself, asks that workspace for a key of
 * the module (`requirePermission`, false where it is not held) and its usecase
 * asks the module gate. A public path or a signed webhook builds no workspace
 * context and never reaches this list.
 *
 *   pm-calendar/callback  where Google and Microsoft return after a member
 *                         connects their calendar (Islestone module A18a);
 *                         each redirects to one fixed URI.
 *   pm-chat/slack/…       where Slack returns after the app was installed, and
 *                         after a member signed in to link their account (A38b).
 */
export const MODULE_FLAT_API_PATHS: readonly string[] = ['pm-calendar/callback', 'pm-chat/slack/callback', 'pm-chat/slack/identity-callback'];

/**
 * The segments after a prefix, or `null` when the path is not canonical (a
 * `%`, a backslash, an empty or dot segment). A path that cannot be read is
 * never admitted on a guess. A trailing slash is tolerated.
 */
function segmentsOf(rest: string): string[] | null {
    if (/[%\\]/.test(rest)) return null;
    const raw = rest.split('/').slice(1);
    const segments = raw.length > 0 && raw[raw.length - 1] === '' ? raw.slice(0, -1) : raw;
    if (segments.some((s) => s === '' || s === '.' || s === '..')) return null;
    return segments;
}

/** Whether a first segment is a granted module's root, which the module gate decides. */
function isModuleRoot(segment: string): boolean {
    return Object.prototype.hasOwnProperty.call(GRANTED_MODULE_ROOTS, segment);
}

/**
 * Whether explicit mode admits a tenant page or tenant API path. The workspace
 * root page is admitted (it only sends the visitor on); the workspace's API
 * root is not. `admin` is admitted by its section, and the admin page index
 * itself. A module root, and a module's admin console section, is admitted
 * HERE because it is not this gate's question: the module gate, asked first in
 * every mode, admits it only by grant.
 */
export function explicitPolicyAdmitsTenantPath(pathname: string): boolean {
    const match = pathname.match(/^(\/api)?\/t\/([^/%\\]+)(\/.*)?$/);
    if (!match) return false;
    const api = match[1] === '/api';
    const segments = segmentsOf(match[3] ?? '');
    if (segments === null) return false;
    const [first, second] = segments;
    if (first === undefined) return !api;
    if (isModuleRoot(first)) return true;
    if (!api && Object.prototype.hasOwnProperty.call(EXPLICIT_PAGE_FAMILIES, first)) {
        return second !== undefined && EXPLICIT_PAGE_FAMILIES[first].includes(second);
    }
    const roots = api ? EXPLICIT_API_ROOTS : EXPLICIT_PAGE_ROOTS;
    if (!roots.includes(first)) return false;
    if (first !== 'admin') return true;
    if (second === undefined) return !api;
    if (moduleOfAdminSection(second) !== null) return true;
    return (api ? EXPLICIT_ADMIN_API_ROOTS : EXPLICIT_ADMIN_PAGE_ROOTS).includes(second);
}

/**
 * The page roots an explicit workspace is offered, for its screens: each page
 * root, and each admin section and page of a family as `<root>/<second>`. The
 * server sends this to the browser instead of this module
 * (`OfferedPagesProvider`), so a screen asks the same lists without shipping
 * them, and a LEGACY workspace is sent nothing. Module roots and module admin
 * sections are not in it, as above.
 */
export function explicitOfferedPages(): string[] {
    return [
        ...EXPLICIT_PAGE_ROOTS,
        ...EXPLICIT_ADMIN_PAGE_ROOTS.map((section) => `admin/${section}`),
        ...Object.entries(EXPLICIT_PAGE_FAMILIES).flatMap(([root, pages]) => pages.map((page) => `${root}/${page}`)),
    ];
}

/** Whether explicit mode admits a flat `/api/<root>/…` path. */
export function explicitPolicyAdmitsFlatApiPath(pathname: string): boolean {
    const match = pathname.match(/^\/api(\/.*)$/);
    if (!match) return false;
    const segments = segmentsOf(match[1]);
    if (segments === null) return false;
    const [first, second] = segments;
    if (first === undefined) return false;
    if (MODULE_FLAT_API_PATHS.includes(segments.join('/'))) return true;
    const family = Object.prototype.hasOwnProperty.call(EXPLICIT_FLAT_API_FAMILIES, first)
        ? EXPLICIT_FLAT_API_FAMILIES[first]
        : undefined;
    if (family !== undefined) return second !== undefined && family.includes(second);
    return EXPLICIT_FLAT_API_ROOTS.includes(first);
}

/** Whether explicit mode admits a request path, tenant or flat. */
export function explicitPolicyAdmitsPath(pathname: string): boolean {
    return /^(?:\/api)?\/t\//.test(pathname)
        ? explicitPolicyAdmitsTenantPath(pathname)
        : explicitPolicyAdmitsFlatApiPath(pathname);
}

/**
 * Where a refused explicit-mode page is sent: the workspace's tasks, a
 * Platform page every role reaches. Never the dashboard, which is GRC's and
 * would be refused again.
 */
export function explicitPolicyHome(tenantSlug: string): string {
    return `/t/${tenantSlug}/tasks`;
}

/**
 * The edge's question for one request: the workspace to send a refused
 * request home to, or `null` when this gate has nothing to say (not a tenant
 * path, no claim entry for its workspace, a legacy workspace, or a path
 * explicit mode admits). A capped claim with no entry defers to the server
 * gates, which read the mode from the database.
 */
export function modulePolicyRefusalSlug(
    pathname: string,
    memberships: ReadonlyArray<{ slug: string; modules?: string }> | null | undefined,
): string | null {
    const match = pathname.match(/^(?:\/api)?\/t\/([^/]+)(?:\/|$)/);
    if (!match) return null;
    const here = memberships?.find((m) => m.slug === match[1]);
    if (!here || here.modules === undefined) return null;
    if (coerceModulePolicy(here.modules) === 'LEGACY') return null;
    return explicitPolicyAdmitsTenantPath(pathname) ? null : match[1];
}
