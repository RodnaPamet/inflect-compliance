/**
 * Which tenant REST paths an API key may call, by its scopes.
 *
 * A key's resource scopes become its `appPermissions`, which `requirePermission`
 * and the granular policies read. But much of the REST surface is gated by the
 * coarse tier alone (`canRead` / `canWrite` / `canAdmin`), and a key's coarse
 * tier comes from ANY of its scopes (`keyAuthorityFromScopes`): one `:write`
 * scope made the key a writer on every coarse-gated register, and every key
 * could read them all.
 *
 * So, before any handler runs, a key other than `*` must hold a scope on the
 * resource its path belongs to (owner decision, 2026-11-12: refuse unmapped):
 *
 *   - a read (`GET`, `HEAD`) needs any scope on that resource;
 *   - a write needs a scope on that resource other than its `read` group.
 *
 * A path whose resource maps to no scope is refused to every key but `*`. This
 * layer only narrows: the route's `requirePermission` and the usecase still
 * decide the action. Each refusal writes an `AUTHZ_DENIED` row.
 *
 * A role-layered module (PM, Islestone module A37) is narrower still: a key
 * reaches its public API (`ModuleKeyApi.root`, `pm/v1`) and no other path of
 * the module, `*` included, and the API only with one of the module's own
 * scopes. So every route the browser uses refuses a key at this one door, a
 * new one without being told, and what a key can read of the module is what the
 * public API answers.
 */
import type { RequestContext } from '@/app-layer/types';
import { appendAuditEntry } from '@/lib/audit';
import { forbidden } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { layerOfKeyScope, moduleRoleLayers, type ModuleRoleLayer } from '@/lib/modules/role-layers';

/**
 * The first segment under `/api/t/<slug>/` → the scope resource that governs
 * it. A segment absent here is unmapped, and only a `*` key reaches it.
 */
export const API_KEY_PATH_RESOURCES: Readonly<Record<string, string>> = {
    'access-reviews': 'access_reviews',
    admin: 'admin',
    'agent-proposals': 'admin',
    // A run is started by a runner's key holding `mcp:orchestrate` (the usecase
    // enforces it) and read with `mcp:read`.
    'agent-runs': 'mcp',
    assets: 'assets',
    'security-testing': 'assets',
    vulnerabilities: 'assets',
    'audit-log': 'admin',
    audits: 'audits',
    automation: 'admin',
    billing: 'admin',
    'notification-settings': 'admin',
    security: 'admin',
    sso: 'admin',
    integrations: 'admin',
    'background-checks': 'personnel',
    devices: 'personnel',
    personnel: 'personnel',
    training: 'personnel',
    'business-continuity': 'continuity',
    clauses: 'frameworks',
    frameworks: 'frameworks',
    'framework-updates': 'frameworks',
    'gap-assessments': 'frameworks',
    'gap-assignments': 'frameworks',
    mapping: 'frameworks',
    controls: 'controls',
    coverage: 'controls',
    questionnaires: 'controls',
    traceability: 'controls',
    evidence: 'evidence',
    files: 'evidence',
    findings: 'findings',
    // Comments on controls, evidence, findings and checklist items (#6037).
    // A key needs `comments:write` to reach the path at all; the route then
    // asks the item's own view key for a read and `comments.create` to post.
    comments: 'comments',
    incidents: 'incidents',
    issues: 'tasks',
    tasks: 'tasks',
    // The company papers list (Inflect Business P38) is a view of tasks, under their keys.
    'company-papers': 'tasks',
    'loss-events': 'risks',
    'risk-appetite': 'risks',
    'risk-matrix-config': 'risks',
    risks: 'risks',
    policies: 'policies',
    processes: 'processes',
    reports: 'reports',
    tests: 'tests',
    'vendor-assessment-reviews': 'vendors',
    'vendor-assessment-templates': 'vendors',
    'vendor-extractions': 'vendors',
    'vendor-proposals': 'vendors',
    vendors: 'vendors',
    // `finance`, `marketing`, `inbox` and `fulfilment` are here too: their keys
    // are in no scope, so `requirePermission` refuses them to every key.
    crm: 'crm',
};

/** Deeper paths governed by a different resource than their first segment, or by one it does not name. */
export const API_KEY_SUB_PATH_RESOURCES: ReadonlyArray<{ prefix: string; resource: string }> = [
    { prefix: 'admin/legacy-access/queue', resource: 'identity_reconciliation' },
    // CRM's section of the admin console is the module's, not the console's.
    { prefix: 'admin/crm', resource: 'crm' },
    // ERP has two scope resources, so its paths are named one by one. The rest
    // (employment, bank, payments, cash) take a person's own keys: no scope
    // carries one, and they stay unmapped.
    ...[
        'accounts', 'allocations', 'books', 'customers', 'cutovers', 'deadlines', 'dimension-values', 'disputes', 'filings', 'imports', 'items',
        'journal-lines', 'journals', 'late-interest-rates', 'lost-effects', 'migration-packs', 'nap-authorities', 'open-items', 'parallel-runs', 'periods',
        'policies', 'protocols', 'record-mappings', 'reference-rates', 'registrations', 'rehearsal', 'restore-hold', 'routed-sources', 'sales-documents', 'stock-costing', 'supplier-bills', 'suppliers', 'tax', 'units', 'vat-checks',
    ].map((segment) => ({ prefix: `erp/${segment}`, resource: 'erp_accounting' })),
    ...['inventory', 'outlets', 'purchasing', 'sales-orders'].map((segment) => ({ prefix: `erp/${segment}`, resource: 'erp_inventory' })),
];

const READ_METHODS = new Set(['GET', 'HEAD']);

/** The resource a tenant API path belongs to, or null when it maps to none. */
export function apiKeyPathResource(pathname: string): string | null {
    const match = /^\/api\/t\/[^/]+\/(.+)$/.exec(pathname);
    if (!match) return null;
    const rest = match[1].replace(/\/+$/, '');
    for (const { prefix, resource } of API_KEY_SUB_PATH_RESOURCES) {
        if (rest === prefix || rest.startsWith(`${prefix}/`)) return resource;
    }
    const first = rest.split('/')[0];
    return Object.prototype.hasOwnProperty.call(API_KEY_PATH_RESOURCES, first)
        ? API_KEY_PATH_RESOURCES[first]
        : null;
}

/**
 * The segments of a tenant API path after the workspace's, each decoded as the
 * router decodes it, or null for any other path: `%70m/projects` is the
 * module's own path, not an unmapped one.
 */
function tenantApiSegments(pathname: string): string[] | null {
    const match = /^\/api\/t\/[^/]+\/(.+)$/.exec(pathname);
    if (!match) return null;
    return match[1].split('/').filter(Boolean).map((segment) => {
        try {
            return decodeURIComponent(segment);
        } catch {
            return segment;
        }
    });
}

const isUnder = (segments: readonly string[], root: readonly string[]): boolean => root.every((part, i) => segments[i] === part);

/** The layered module a tenant API path belongs to: the module's paths share its public API's first segment. */
function layerOfPath(segments: readonly string[]): ModuleRoleLayer | null {
    return moduleRoleLayers().find((l) => isUnder(segments, l.keyApi.root.split('/').slice(0, 1))) ?? null;
}

export type ApiKeyPathRefusal =
    | { reason: 'unmapped_path'; resource: null }
    | { reason: 'no_scope_on_resource' | 'read_only_scope' | 'module_public_api_only'; resource: string };

/** The rule for a layered module's path: its public API only, with one of its own scopes, and not a read scope alone to write. */
function moduleRefusal(layer: ModuleRoleLayer, scopes: readonly string[], method: string, segments: readonly string[]): ApiKeyPathRefusal | null {
    const resource = layer.keyApi.root;
    if (!isUnder(segments, resource.split('/'))) return { reason: 'module_public_api_only', resource };
    const named = scopes.filter((s) => layerOfKeyScope(s) === layer);
    if (named.length === 0) return { reason: 'no_scope_on_resource', resource };
    if (READ_METHODS.has(method.toUpperCase())) return null;
    return named.some((s) => !s.endsWith(':read')) ? null : { reason: 'read_only_scope', resource };
}

/** Why a key with these scopes may not make this request, or null when it may. */
export function apiKeyPathRefusal(
    scopes: readonly string[],
    method: string,
    pathname: string,
): ApiKeyPathRefusal | null {
    const segments = tenantApiSegments(pathname);
    const layer = segments && layerOfPath(segments);
    if (segments && layer) return moduleRefusal(layer, scopes, method, segments);
    if (scopes.includes('*')) return null;
    const resource = apiKeyPathResource(pathname);
    if (!resource) return { reason: 'unmapped_path', resource: null };
    const actions = scopes
        .filter((s) => s.startsWith(`${resource}:`))
        .map((s) => s.slice(resource.length + 1));
    if (actions.length === 0) return { reason: 'no_scope_on_resource', resource };
    if (READ_METHODS.has(method.toUpperCase())) return null;
    return actions.some((a) => a !== 'read') ? null : { reason: 'read_only_scope', resource };
}

const REFUSAL_MESSAGE: Record<ApiKeyPathRefusal['reason'], string> = {
    unmapped_path: 'This API key cannot call this endpoint: it is available only to keys with full access (*).',
    no_scope_on_resource: 'This API key has no scope for this resource.',
    read_only_scope: 'This API key may only read this resource.',
    module_public_api_only: 'An API key reaches this module through its public API only.',
};

/** Refuse, with an `AUTHZ_DENIED` row, a key request outside its scopes. */
export async function assertApiKeyMayReachPath(
    ctx: RequestContext,
    surface: { method: string; path: string },
): Promise<void> {
    if (!ctx.apiKeyId) return;
    const refusal = apiKeyPathRefusal(ctx.apiKeyScopes ?? [], surface.method, surface.path);
    if (!refusal) return;
    try {
        await appendAuditEntry({
            tenantId: ctx.tenantId,
            userId: ctx.userId,
            actorType: 'API_KEY',
            entity: 'TenantApiKey',
            entityId: ctx.apiKeyId,
            action: 'AUTHZ_DENIED',
            details: `API key refused for ${surface.method} ${surface.path}: outside its scopes`,
            detailsJson: {
                category: 'access',
                event: 'authz_denied',
                gate: 'api_key_path_scope',
                reason: refusal.reason,
                resource: refusal.resource,
                apiKeyId: ctx.apiKeyId,
                method: surface.method,
                path: surface.path,
            },
            requestId: ctx.requestId,
            metadataJson: { apiKeyId: ctx.apiKeyId, reason: refusal.reason },
        });
    } catch (err) {
        logger.warn('audit: failed to record API-key path-scope AUTHZ_DENIED', {
            requestId: ctx.requestId,
            tenantId: ctx.tenantId,
            error: err instanceof Error ? err.message : 'a non-Error value was thrown',
        });
    }
    throw forbidden(REFUSAL_MESSAGE[refusal.reason]);
}
