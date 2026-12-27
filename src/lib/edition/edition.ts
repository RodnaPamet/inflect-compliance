/**
 * Product editions (Infleqt Audit 0b, `docs/infleqt-audit-roadmap.md`).
 *
 * An organization has an edition, and every workspace under it shows that
 * product. `COMPLIANCE` is Inflect Compliance, whole. `AUDIT` is Infleqt
 * Audit: only the tenant pages and API routes listed here are reachable.
 *
 * Pure and client-safe: no server import, so the edge, the server gates and
 * the navigation all ask this one module. The lists are ALLOWLISTS. A page or
 * route added to the product is outside the audit edition until it is listed
 * here, so a new feature never reaches an audit firm by accident.
 */

export const PRODUCT_EDITIONS = ['COMPLIANCE', 'AUDIT'] as const;
export type ProductEdition = (typeof PRODUCT_EDITIONS)[number];

/** The refusal code every server gate uses for a path outside the edition. */
export const NOT_IN_EDITION = 'NOT_IN_EDITION' as const;

/**
 * A stored or claimed value as an edition. No organization (null, undefined)
 * is `COMPLIANCE`: a workspace with no organization is the product as it has
 * always been. Any value this build does not know is read as `AUDIT`, the
 * narrower product, so an unknown edition never widens what is reachable.
 */
export function coerceEdition(value: unknown): ProductEdition {
    if (value === null || value === undefined || value === 'COMPLIANCE') return 'COMPLIANCE';
    return 'AUDIT';
}

/** First segments under `/t/[slug]/` an audit-edition workspace reaches. */
export const AUDIT_EDITION_PAGE_ROOTS: readonly string[] = [
    'dashboard',
    'audits',
    'controls',
    'tests',
    'risks',
    'frameworks',
    'clauses',
    'coverage',
    'framework-updates',
    'evidence',
    'findings',
    'tasks',
    'calendar',
    'reports',
    'notifications',
    // A person's own security pages (MFA enrolment and challenge, sessions).
    'security',
    'auth',
    // The External auditor's read-only namespace.
    'external-audit',
    // The Client's namespace (Phase 2): its frame refuses every other role.
    'client',
    'admin',
];

/**
 * First TWO segments refused under a root the edition keeps, pages and API
 * alike: AI risk assessment, the AI system register and the NIS2 assessments
 * (owner decision 6). Risks and Audits keep every other subpage (decision 5).
 */
export const AUDIT_EDITION_REFUSED_SUBROOTS: readonly string[] = ['risks/ai', 'risks/ai-systems', 'audits/nis2-gap'];

/** The two pages under a framework that exist for NIS2 alone, refused with it. */
export const AUDIT_EDITION_REFUSED_FRAMEWORK_PAGES: readonly string[] = ['self-assessment', 'readiness'];

/** Second segments under `/t/[slug]/admin/`. The admin index itself is admitted. */
export const AUDIT_EDITION_ADMIN_PAGE_ROOTS: readonly string[] = [
    'members',
    'roles',
    'rbac',
    'security',
    'sso',
    'scim',
    'entra',
    'audit-log',
    'notifications',
    'external-auditors',
    'api-keys',
    'privacy',
    'dsar-requests',
    'risk-appetite',
    'risk-matrix',
];

/** First segments under `/api/t/[slug]/`. */
export const AUDIT_EDITION_API_ROOTS: readonly string[] = [
    'audit-log',
    'audits',
    'calendar',
    'clauses',
    // The Client's namespace (3b): its list, request page, uploads, links,
    // comments and colleagues. Without it every Client call from the
    // namespace's pages was refused here, in the only edition that has
    // Clients. `getClientCtx` refuses every other role.
    'client',
    'comments',
    'content-translations',
    'controls',
    'coverage',
    'dashboard',
    'evidence',
    'external-audit',
    'files',
    'findings',
    'framework-updates',
    'frameworks',
    'loss-events',
    'mapping',
    'notification-settings',
    'notifications',
    'reports',
    'risk-appetite',
    'risk-matrix-config',
    'risks',
    'search',
    'security',
    'sso',
    'tasks',
    'tests',
    'traceability',
    'users',
    'admin',
];

/** Second segments under `/api/t/[slug]/admin/`. The bare prefix is not a route. */
export const AUDIT_EDITION_ADMIN_API_ROOTS: readonly string[] = [
    'api-keys',
    'av-rescan',
    'calendar',
    // The Members page's Client people section (2c), which exists only in
    // this edition; its routes take `admin.members`.
    'client-people',
    'dsar-requests',
    'external-auditors',
    'files',
    'financial-year-end',
    'invites',
    'key-rotation',
    'members',
    'risk-matrix-config',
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
 * The flat API routes (`/api/<root>`, no tenant in the path) an audit-edition
 * workspace's session reaches. They resolve the session's primary workspace.
 */
export const AUDIT_EDITION_FLAT_API_ROOTS: readonly string[] = [
    'tasks',
    'notifications',
    'audit-log',
    'audits',
    'mapping',
    'findings',
    'clauses',
    'dashboard',
    'evidence',
];

/**
 * Flat API paths admitted by their first TWO segments, where the first alone
 * names a family the edition does not keep. The calendar's OAuth callbacks
 * live under `/api/integrations/calendar/`; Calendar is in the edition, the
 * rest of `/api/integrations/` is not (0H found the callbacks refused).
 */
export const AUDIT_EDITION_FLAT_API_PREFIXES: readonly string[] = ['integrations/calendar'];

interface TenantPath {
    readonly api: boolean;
    /** Segments after the slug; empty for the workspace root. */
    readonly segments: readonly string[];
}

/**
 * A tenant path's segments, or `null` when it is not one or is not canonical
 * (a `%`, a backslash, an empty or dot segment). A path that cannot be read
 * is never admitted on a guess.
 */
function parseTenantPath(pathname: string): TenantPath | null {
    if (/[%\\]/.test(pathname)) return null;
    const match = pathname.match(/^(\/api)?\/t\/([^/]+)(\/.*)?$/);
    if (!match) return null;
    const raw = (match[3] ?? '').split('/').slice(1);
    const segments = raw.length > 0 && raw[raw.length - 1] === '' ? raw.slice(0, -1) : raw;
    if ([match[2], ...segments].some((s) => s === '' || s === '.' || s === '..')) return null;
    return { api: match[1] === '/api', segments };
}

/** Whether `pathname` is a `/t/…` or `/api/t/…` path at all. */
export function isEditionGatedTenantPath(pathname: string): boolean {
    return /^(\/api)?\/t\/[^/]+(\/|$)/.test(pathname);
}

/**
 * Whether an edition admits a tenant page or tenant API path. `COMPLIANCE`
 * admits everything. `AUDIT` admits a path only when its first segment is
 * listed, and under `admin` only when its second is; a refused sub-root
 * (`AUDIT_EDITION_REFUSED_SUBROOTS`) is out whatever its root.
 */
export function editionAdmitsTenantPath(edition: ProductEdition, pathname: string): boolean {
    if (edition === 'COMPLIANCE') return true;
    const path = parseTenantPath(pathname);
    if (!path) return false;
    const [first, second, third] = path.segments;
    if (first === undefined) return !path.api;
    const roots = path.api ? AUDIT_EDITION_API_ROOTS : AUDIT_EDITION_PAGE_ROOTS;
    if (!roots.includes(first)) return false;
    if (first === 'frameworks' && AUDIT_EDITION_REFUSED_FRAMEWORK_PAGES.includes(third)) return false;
    if (first !== 'admin') return !AUDIT_EDITION_REFUSED_SUBROOTS.includes(`${first}/${second}`);
    if (second === undefined) return !path.api;
    return (path.api ? AUDIT_EDITION_ADMIN_API_ROOTS : AUDIT_EDITION_ADMIN_PAGE_ROOTS).includes(second);
}

/** Whether an edition admits a flat `/api/<root>/…` path. */
export function editionAdmitsFlatApiPath(edition: ProductEdition, pathname: string): boolean {
    if (edition === 'COMPLIANCE') return true;
    if (/[%\\]/.test(pathname)) return false;
    const match = pathname.match(/^\/api\/([^/]+)(?:\/([^/]+))?(?:\/|$)/);
    if (match === null) return false;
    if (AUDIT_EDITION_FLAT_API_ROOTS.includes(match[1])) return true;
    return match[2] !== undefined && AUDIT_EDITION_FLAT_API_PREFIXES.includes(`${match[1]}/${match[2]}`);
}

/** Where a refused page request is sent: the workspace's dashboard. */
export function editionHome(tenantSlug: string): string {
    return `/t/${tenantSlug}/dashboard`;
}

/** `?notice=` on the dashboard, or on the tasks of a workspace that has none: the reader was sent there by a module's own page. */
export const MODULE_CLOSED = 'module-closed';

/** The dashboard, as a person is sent to it who may not open a module's page: it tells them why. */
export function moduleClosedHome(tenantSlug: string): string {
    return `${editionHome(tenantSlug)}?notice=${MODULE_CLOSED}`;
}

/**
 * The edge's question for one request: the workspace to send a refused
 * request home to, or `null` when this gate has nothing to say (not a tenant
 * path, no claim entry for its workspace, or a path the edition admits). A
 * capped claim with no entry defers to the server gates, which read the
 * edition from the database.
 */
export function editionRefusalSlug(
    pathname: string,
    memberships: ReadonlyArray<{ slug: string; edition?: string }> | null | undefined,
): string | null {
    const match = pathname.match(/^(?:\/api)?\/t\/([^/]+)(?:\/|$)/);
    if (!match) return null;
    const here = memberships?.find((m) => m.slug === match[1]);
    if (!here || here.edition === undefined) return null;
    return editionAdmitsTenantPath(coerceEdition(here.edition), pathname) ? null : match[1];
}

/**
 * Whether a tenant PAGE is in the edition, for a server gate that holds the
 * path the middleware stamped. With no path to judge an audit-edition page is
 * refused: nothing shows the page is in the edition.
 */
export function editionAdmitsPage(edition: ProductEdition, pathname: string | null | undefined): boolean {
    if (edition === 'COMPLIANCE') return true;
    if (!pathname) return false;
    return editionAdmitsTenantPath(edition, pathname);
}

/**
 * The surfaces that reach a workspace WITHOUT a tenant context builder, and so
 * without `assertEditionAdmitsRequest` (Infleqt Audit 0H). Each authenticates
 * its own way — a device token, an API key at `/api/mcp`, a peer's signature,
 * a public slug or share token, an integration's own credential — and finds
 * the workspace from that, so the edition has to be asked at that point.
 *
 * Infleqt Audit admits none of them (owner decision 2026-12-10, roadmap 0H):
 * they serve modules the edition hides (devices, the trust center, vendors,
 * integrations) or are AI features (MCP, A2A). A brand-new audit firm cannot
 * set any of them up; the refusal is for an organization switched to the
 * audit edition with them already configured.
 *
 * `tests/unit/edition-route-walk.test.ts` holds the population: every route
 * and page outside the tenant tree that names a workspace is either here or
 * classified there with a reason.
 */
export const EDITION_SIDE_DOORS = [
    'mcp',
    'a2a',
    'agent-run',
    'device-report',
    'trust-center',
    'vendor-assessment',
    'integration-inbound',
    // A message Microsoft delivers to an agent's Entra identity (Agent 365
    // Step 6b): an AI feature, found by the slug in its URL.
    'agent365-message',
] as const;
export type EditionSideDoor = (typeof EDITION_SIDE_DOORS)[number];

/** Whether an edition admits a side door. Pure, so every surface asks the same rule. */
export function editionAdmitsSideDoor(edition: ProductEdition, _door: EditionSideDoor): boolean {
    return edition === 'COMPLIANCE';
}


/**
 * A `Tenant` where-fragment that finds only workspaces whose edition admits a
 * side door. A surface that looks its workspace up by slug or id and answers
 * an unknown one with "not found" spreads this into that lookup, so an
 * audit-edition workspace gets exactly the answer an unknown slug gets and
 * nothing tells a caller the workspace exists.
 *
 * Positive, not negative: it names the editions that admit the door, so an
 * edition added later admits nothing until somebody says it does.
 */
export function sideDoorTenantWhere(door: EditionSideDoor): {
    OR: [{ organizationId: null }, { organization: { productEdition: { in: ProductEdition[] } } }];
} {
    const admitting = PRODUCT_EDITIONS.filter((edition) => editionAdmitsSideDoor(edition, door));
    return { OR: [{ organizationId: null }, { organization: { productEdition: { in: [...admitting] } } }] };
}

// ─── The organization console (Infleqt Audit 1a) ─────────────────────

/**
 * The organization-console pages an audit firm keeps (owner decision
 * 2026-12-10, 1a): its clients, its people, its settings and its audit log,
 * and since 4b (decision 85) its home, `''`, where the console's root page is
 * the firm dashboard rather than the portfolio. The compliance-programme views
 * (cross-workspace roll-ups, initiatives) are not part of Infleqt Audit.
 */
export const AUDIT_EDITION_ORG_PAGE_ROOTS: readonly string[] = ['', 'tenants', 'members', 'settings', 'audit'];

/**
 * The organization API an audit firm keeps. `''` is the organization itself
 * (`GET /api/org/:slug`); `request-fields` is the firm's three request
 * fields (4Ug). The AI switches, the evaluation nightlies and every
 * portfolio read are not part of the edition.
 */
export const AUDIT_EDITION_ORG_API_ROOTS: readonly string[] = ['', 'tenants', 'members', 'invites', 'audit-log', 'request-fields'];

interface OrgPath {
    readonly api: boolean;
    readonly first: string;
}

function parseOrgPath(pathname: string): OrgPath | null {
    if (/[%\\]/.test(pathname)) return null;
    const match = pathname.match(/^(\/api)?\/org\/([^/]+)(\/.*)?$/);
    if (!match) return null;
    const raw = (match[3] ?? '').split('/').slice(1);
    const segments = raw.length > 0 && raw[raw.length - 1] === '' ? raw.slice(0, -1) : raw;
    if ([match[2], ...segments].some((s) => s === '' || s === '.' || s === '..')) return null;
    return { api: match[1] === '/api', first: segments[0] ?? '' };
}

/** Whether a path is under an organization's console or API. */
export function isEditionGatedOrgPath(pathname: string): boolean {
    return /^(\/api)?\/org\/[^/]+(\/|$)/.test(pathname);
}

/**
 * Whether an edition admits an organization-console path. A firm's console
 * opens on its own home (`orgEditionHome`), which renders the firm dashboard
 * in place of the portfolio (Infleqt Audit 4b).
 */
export function editionAdmitsOrgPath(edition: ProductEdition, pathname: string): boolean {
    if (edition === 'COMPLIANCE') return true;
    const path = parseOrgPath(pathname);
    if (!path) return false;
    return (path.api ? AUDIT_EDITION_ORG_API_ROOTS : AUDIT_EDITION_ORG_PAGE_ROOTS).includes(path.first);
}

/** Where a refused organization page sends its reader: the firm dashboard (4b, decision 85). */
export function orgEditionHome(orgSlug: string): string {
    return `/org/${orgSlug}`;
}

/**
 * The organization slug whose edition refuses this path, from the session's
 * organization claim, or `null`. A claim entry with no edition is the whole
 * product; a slug the claim does not hold is left to the other gates.
 */
export function orgEditionRefusalSlug(
    pathname: string,
    orgMemberships: ReadonlyArray<{ slug: string; edition?: string }> | null | undefined,
): string | null {
    const match = pathname.match(/^(?:\/api)?\/org\/([^/]+)(?:\/|$)/);
    if (!match) return null;
    const here = orgMemberships?.find((m) => m.slug === match[1]);
    if (!here || here.edition === undefined) return null;
    return editionAdmitsOrgPath(coerceEdition(here.edition), pathname) ? null : match[1];
}
