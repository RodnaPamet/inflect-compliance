/**
 * The Inflect Business route and data map, and the legacy edition access
 * baseline, both read off the checkout (`docs/inflect-business/`).
 *
 * Two tests stand on this module:
 *
 *   - `tests/unit/module-ownership-map.test.ts` holds the curated map
 *     (`docs/inflect-business/ownership-map.json`) equal to the resources on
 *     disk: every route root, side door, role, job and Prisma model has an
 *     owner, and nothing the map names is gone.
 *   - `tests/unit/legacy-edition-access-baseline.test.ts` holds what each
 *     legacy workspace profile can reach equal to the archived snapshot
 *     (`docs/inflect-business/legacy-access-baseline.tsv`), so registering
 *     the CRM and ERP modules cannot widen or narrow legacy access without a
 *     reviewed change to that file.
 *
 * ═══ GRANULARITY ═══
 *
 * The MAP is keyed by route ROOT: the first segment after the workspace (or
 * the organization), and under `admin` the first two. That is the granularity
 * at which `src/lib/edition/edition.ts` decides, and at which a module owns a
 * register. A route of another module under a shared root is named in
 * `routeOverrides`, by its template.
 *
 * The BASELINE is keyed by route TEMPLATE and, for an API route, METHOD
 * (`api:evidence/[id] GET`). Keying it by root would let a new route
 * under a root every legacy workspace already reaches (a CRM report under
 * `reports`) arrive without changing a row; keyed by template and method,
 * every new route or method is a new row and a reviewed diff. Every page and
 * every route handler under `src/app` counts, a handler outside `src/app/api`
 * (`.well-known/*`) included, in every extension Next.js accepts; the map
 * test also refuses a page, route, layout or load file in any but the
 * canonical extension, because the side-door table and the layout reads name
 * only those.
 *
 * ═══ WHAT A DECISION RECORDS ═══
 *
 * Four layers, read without walking the middleware a second time:
 *
 *   1. The side door, when the route is one (`edition-side-doors.ts`).
 *   2. The edition rule. The edge, the API context builders and the `(app)`
 *      layout all ask the same functions in `edition.ts`, and
 *      `tests/unit/edition-route-walk.test.ts` proves each gate applies them
 *      over every route on disk.
 *   3. The gates stricter than the edition (`AUDIT_EDITION_ONLY_GATES`): the
 *      Client's context, the Client people usecase, the firm's client team,
 *      what an audit firm adds to evidence requests (owner decision 168: the
 *      list, page and form are both products') and the status-bell switch
 *      refuse every workspace outside the audit edition, which the Compliance
 *      edition's "every tenant path" would otherwise read as admitted. Every
 *      file that reads the edition is classified in `EDITION_READERS`, so a
 *      new gate cannot go unread.
 *   4. A route the edition does not decide at all (a flat route that builds no
 *      workspace context, a public page) is UNGATED, never ADMIT: it
 *      authenticates by its own credential or is public.
 *
 * NOT recorded: what each role reaches inside an admitted route (the role
 * suites), and the per-workspace switches (the process canvas module, the two
 * agent switches, Managed Agents), which narrow inside an edition and never
 * widen it. A baseline row is therefore an upper bound on a legacy profile's
 * reach, which is the direction "legacy access expands silently" needs.
 *
 * A baseline RECORDS; it does not judge. The first computation recorded the
 * audit firm's Client API as refused, which was a defect in the edition rule
 * (every Client page called an API the edition refused), fixed separately.
 * `tests/unit/module-ownership-map.test.ts` cross-checks the map against the
 * audit edition in both directions so a mismatch like that is a test failure,
 * not a row.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import {
    AUDIT_EDITION_FLAT_API_PREFIXES,
    EDITION_SIDE_DOORS,
    coerceEdition,
    editionAdmitsFlatApiPath,
    editionAdmitsOrgPath,
    editionAdmitsSideDoor,
    editionAdmitsTenantPath,
    type ProductEdition,
} from '@/lib/edition/edition';
import { editionAdmitsTenantRole } from '@/lib/edition/roles';
import { classifyModulePath, moduleGateRefusal, type GrantedModuleId } from '@/lib/modules/gate';
import { explicitPolicyAdmitsFlatApiPath, explicitPolicyAdmitsTenantPath } from '@/lib/modules/policy';

import { sideDoorOf } from './edition-side-doors';
import { repoFiles, repoRelative, REPO_ROOT } from './repo-files';
import { codeOf, declarationOf, functionBodyOf } from './source-blocks';

// ─── The map ────────────────────────────────────────────────────────

export const MODULES = ['PLATFORM', 'GRC', 'AUDIT', 'CRM', 'ERP', 'PM'] as const;
export type Module = (typeof MODULES)[number];

export const OWNERSHIP_MAP_PATH = 'docs/inflect-business/ownership-map.json';
export const ACCESS_BASELINE_PATH = 'docs/inflect-business/legacy-access-baseline.tsv';

export interface OwnedEntry {
    readonly owner: Module;
    /** Other modules that use this resource today. Never the owner itself. */
    readonly shared?: readonly Module[];
    readonly note?: string;
}

export interface OwnershipMap {
    readonly modules: readonly Module[];
    /** Roots reserved for a module that has no route yet, by first segment. */
    readonly reservedRoots: Readonly<Record<string, Module>>;
    readonly routes: Readonly<Record<string, OwnedEntry>>;
    /**
     * A route whose owner differs from its root's, by baseline id
     * (`<surface>:<template>`): how a CRM or ERP route under a shared root
     * (`reports`) is owned.
     */
    readonly routeOverrides: Readonly<Record<string, OwnedEntry>>;
    readonly sideDoors: Readonly<Record<string, OwnedEntry>>;
    readonly roles: Readonly<Record<string, OwnedEntry>>;
    readonly jobs: Readonly<Record<string, OwnedEntry>>;
    /** Default owner of every model in a `prisma/schema/*.prisma` file. */
    readonly schemaFiles: Readonly<Record<string, Module>>;
    /** A model whose owner differs from its file's default. */
    readonly modelOverrides: Readonly<Record<string, OwnedEntry>>;
}

export function readOwnershipMap(): OwnershipMap {
    return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, OWNERSHIP_MAP_PATH), 'utf8')) as OwnershipMap;
}

// ─── The route population ───────────────────────────────────────────

export const SURFACES = ['page', 'api', 'flat', 'org-page', 'org-api', 'public'] as const;
export type Surface = (typeof SURFACES)[number];

/** A page has no method column; every route row names one. */
export const PAGE_METHOD = '-';
const HTTP_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;

export interface RouteOnDisk {
    readonly surface: Surface;
    /** Root key, e.g. `controls`, `admin/members`, `integrations/calendar`. */
    readonly key: string;
    /** The route's template below its tree, e.g. `controls/[controlId]`; `(root)` for none. */
    readonly template: string;
    /** Repo-relative file. */
    readonly rel: string;
    /** A concrete URL for it, every dynamic segment filled in. */
    readonly url: string;
    /** The HTTP methods a route file exports; `['-']` for a page. */
    readonly methods: readonly string[];
}

const TENANT_PAGE_TREE = 'src/app/t/[tenantSlug]';
const TENANT_API_TREE = 'src/app/api/t/[tenantSlug]';
const ORG_PAGE_TREE = 'src/app/org/[orgSlug]';
const ORG_API_TREE = 'src/app/api/org/[orgSlug]';

/** Next.js's default page extensions: `tsx`, `ts`, `jsx`, `js`. */
const PAGE_FILE = /(^|\/)page\.(tsx|ts|jsx|js)$/;
const ROUTE_FILE = /(^|\/)route\.(tsx|ts|jsx|js)$/;

/**
 * The extension each special file uses in this repository. Next.js accepts
 * any of the four, but `edition-side-doors.ts`, `edition-route-walk.test.ts`
 * and the layout reads below name these, so a file in another extension
 * would be read as no door or no layout. The map test refuses one.
 */
const CANONICAL_SPECIAL_FILES: Readonly<Record<string, string>> = { page: 'tsx', route: 'ts', layout: 'tsx', load: 'ts' };

/** Files under `src/app` named page, route, layout or load in a non-canonical extension. */
export function nonCanonicalSpecialFiles(): string[] {
    return repoFiles({ under: 'src/app', extensions: ['.tsx', '.ts', '.jsx', '.js'] })
        .map(repoRelative)
        .filter((rel) => {
            const m = /(?:^|\/)(page|route|layout|load)\.(tsx|ts|jsx|js)$/.exec(rel);
            return m !== null && CANONICAL_SPECIAL_FILES[m[1]] !== m[2];
        })
        .sort();
}

/** The path segments below `prefix`, route groups and the file name dropped. */
function segmentsBelow(rel: string, prefix: string): string[] {
    const parts = rel.slice(prefix.length).split('/');
    parts.pop();
    return parts.filter((s) => s !== '' && !/^\(.*\)$/.test(s));
}

function fill(segments: readonly string[]): string {
    return segments
        .map((s) => s.replace(/^\[\[?\.\.\.([^\]]+)\]\]?$/, '$1-1').replace(/^\[([^\]]+)\]$/, '$1-1'))
        .join('/');
}

/** `admin/<second>` under admin, else the first segment; `(root)` for none. */
function tenantKey(segments: readonly string[]): string {
    const [first, second] = segments;
    if (first === undefined) return '(root)';
    if (first === 'admin' && second !== undefined) return `admin/${second}`;
    return first;
}

/**
 * A flat API route's key: its first segment, or its first two where the audit
 * edition admits a family by two segments (`integrations/calendar`), so the
 * key never mixes two decisions.
 */
function flatKey(segments: readonly string[]): string {
    const [first, second] = segments;
    if (first === undefined) return '(root)';
    const twoSegmentFamily = AUDIT_EDITION_FLAT_API_PREFIXES.some((p) => p.startsWith(`${first}/`));
    return twoSegmentFamily && second !== undefined ? `${first}/${second}` : first;
}

function template(segments: readonly string[]): string {
    return segments.length ? segments.join('/') : '(root)';
}

function within(rel: string, tree: string): boolean {
    return rel.startsWith(`${tree}/`);
}

const codeCache = new Map<string, string>();
/** A file's code with comments masked; '' for a file that does not exist. */
function code(rel: string): string {
    let c = codeCache.get(rel);
    if (c === undefined) {
        const abs = path.join(REPO_ROOT, rel);
        c = fs.existsSync(abs) ? codeOf(fs.readFileSync(abs, 'utf8')) : '';
        codeCache.set(rel, c);
    }
    return c;
}

/**
 * The methods a route file exports: `export async function GET`, `export
 * const GET =`, and `export { x as GET }`. A route file exporting none is
 * returned as `[]`, which the baseline test refuses.
 */
export function exportedMethods(source: string): string[] {
    const found = new Set<string>();
    for (const m of HTTP_METHODS) {
        const declared = new RegExp(`\\bexport\\s+(?:async\\s+)?(?:function\\s+${m}\\b|const\\s+${m}\\b)`);
        const reexported = new RegExp(`\\bexport\\s*\\{[^}]*\\bas\\s+${m}\\b[^}]*\\}|\\bexport\\s*\\{[^}]*(?:^|[\\s,{])${m}(?:[\\s,}])`);
        if (declared.test(source) || reexported.test(source)) found.add(m);
    }
    return HTTP_METHODS.filter((m) => found.has(m));
}

let cachedPopulation: readonly RouteOnDisk[] | null = null;

/** Every page and API route on disk, with its root key, template and methods. */
export function routePopulation(): readonly RouteOnDisk[] {
    if (cachedPopulation) return cachedPopulation;
    const all = repoFiles({ under: 'src/app', extensions: ['.tsx', '.ts', '.jsx', '.js'] }).map(repoRelative);
    const pages = all.filter((rel) => PAGE_FILE.test(rel));
    const routes = all.filter((rel) => ROUTE_FILE.test(rel));
    const out: RouteOnDisk[] = [];
    const page = (surface: Surface, key: string, s: string[], rel: string, url: string) =>
        out.push({ surface, key, template: template(s), rel, url, methods: [PAGE_METHOD] });
    const route = (surface: Surface, key: string, s: string[], rel: string, url: string) =>
        out.push({ surface, key, template: template(s), rel, url, methods: exportedMethods(code(rel)) });

    for (const rel of pages) {
        if (within(rel, TENANT_PAGE_TREE)) {
            const s = segmentsBelow(rel, TENANT_PAGE_TREE);
            page('page', tenantKey(s), s, rel, `/t/acme${s.length ? '/' + fill(s) : ''}`);
        } else if (within(rel, ORG_PAGE_TREE)) {
            const s = segmentsBelow(rel, ORG_PAGE_TREE);
            page('org-page', s[0] ?? '(root)', s, rel, `/org/firm${s.length ? '/' + fill(s) : ''}`);
        } else {
            const s = segmentsBelow(rel, 'src/app');
            page('public', s[0] ?? '(root)', s, rel, `/${fill(s)}`);
        }
    }
    for (const rel of routes) {
        // A route handler outside `src/app/api` answers on a page path: the
        // edge decides it as that page (`.well-known/*`, or one under the
        // workspace tree), so it takes the page surface with its methods.
        if (!rel.startsWith('src/app/api/')) {
            if (within(rel, TENANT_PAGE_TREE)) {
                const s = segmentsBelow(rel, TENANT_PAGE_TREE);
                route('page', tenantKey(s), s, rel, `/t/acme${s.length ? '/' + fill(s) : ''}`);
            } else if (within(rel, ORG_PAGE_TREE)) {
                const s = segmentsBelow(rel, ORG_PAGE_TREE);
                route('org-page', s[0] ?? '(root)', s, rel, `/org/firm${s.length ? '/' + fill(s) : ''}`);
            } else {
                const s = segmentsBelow(rel, 'src/app');
                route('public', s[0] ?? '(root)', s, rel, `/${fill(s)}`);
            }
        } else if (within(rel, TENANT_API_TREE)) {
            const s = segmentsBelow(rel, TENANT_API_TREE);
            route('api', tenantKey(s), s, rel, `/api/t/acme/${fill(s)}`);
        } else if (within(rel, ORG_API_TREE)) {
            const s = segmentsBelow(rel, ORG_API_TREE);
            route('org-api', s[0] ?? '(root)', s, rel, `/api/org/firm${s.length ? '/' + fill(s) : ''}`);
        } else {
            const s = segmentsBelow(rel, 'src/app/api');
            route('flat', flatKey(s), s, rel, `/api/${fill(s)}`);
        }
    }
    cachedPopulation = out.sort((a, b) => a.rel.localeCompare(b.rel));
    return cachedPopulation;
}

/** `<surface>:<key>`, the map's key for a route's root. */
export function routeId(r: Pick<RouteOnDisk, 'surface' | 'key'>): string {
    return `${r.surface}:${r.key}`;
}

/** `<surface>:<template>`, one route; `routeOverrides` is keyed by it. */
export function routeTemplateId(r: Pick<RouteOnDisk, 'surface' | 'template'>): string {
    return `${r.surface}:${r.template}`;
}

/** The baseline row id: the route, and for an API route ` <METHOD>`. */
export function baselineRowId(surface: string, key: string, method: string): string {
    return method === PAGE_METHOD ? `${surface}:${key}` : `${surface}:${key} ${method}`;
}

// ─── Decisions ──────────────────────────────────────────────────────

/**
 * The three legacy workspace profiles. An ungrouped workspace has no
 * organization (edition read as Compliance by construction); the other two
 * sit under an organization whose stored edition is the one named.
 */
export const LEGACY_PROFILES = [
    { name: 'ungrouped', stored: null, organization: false },
    { name: 'compliance', stored: 'COMPLIANCE', organization: true },
    { name: 'audit-firm', stored: 'AUDIT', organization: true },
] as const;
export type ProfileName = (typeof LEGACY_PROFILES)[number]['name'];
type Profile = (typeof LEGACY_PROFILES)[number];

/**
 * ADMIT and REFUSE are the gates' answer. UNGATED: no edition gate decides the
 * route (it authenticates by its own credential or session, or names no
 * workspace). N/A: the profile has no organization, so an organization route
 * has no subject.
 */
export type Decision = 'ADMIT' | 'REFUSE' | 'UNGATED' | 'N/A';

/** The names that put a request through `assertEditionAdmitsRequest`. */
const CONTEXT_BUILDERS = /\b(getTenantCtx|getLegacyCtx|getExternalAuditCtx|getClientCtx|requirePermission|requireAnyPermission)\b/;

// CommonJS on purpose: the one rule every check reads for which module a path is.
const moduleRule = require('../../eslint-rules/module-boundaries') as {
    moduleOfPath(rel: string): GrantedModuleId | null;
};

/** A module usecase asking the workspace it acts in whether it holds the module, or may still read it after a plan has ended (8.1b). */
const MODULE_HOLD_CHECK = /\b(readHeldModules|readHeldModulesById|assertTenantHoldsModule|tenantHoldsModule|readModuleAccess|readModuleAccessById|tenantMayReadModule)\(/;

/**
 * The module a flat route or a public page answers for, when it is module
 * code whose usecase asks the workspace it acts in for that module (P03.1b:
 * the public CRM intake endpoint has no session; the form names the
 * workspace, and the usecase refuses one that does not hold CRM. P08.3d: the
 * customer's booking link page asks the same of the link's workspace before
 * it reads or shows anything). Null otherwise, so a flat route or public page
 * under a module's name that asks nothing stays UNGATED, which the widening
 * check refuses for every legacy profile.
 */
export function moduleSelfGateOf(route: RouteOnDisk): GrantedModuleId | null {
    if ((route.surface !== 'flat' && route.surface !== 'public') || route.rel.startsWith('(probe)')) return null;
    const owner = moduleRule.moduleOfPath(route.rel);
    if (!owner) return null;
    const usecases = [...code(route.rel).matchAll(/from '@\/(app-layer\/usecases\/[^']+)'/g)].map((m) => `src/${m[1]}.ts`);
    const asks = usecases.some((rel) => {
        if (moduleRule.moduleOfPath(rel) !== owner) return false;
        const src = code(rel);
        return MODULE_HOLD_CHECK.test(src) && src.includes(`'${owner}'`);
    });
    return asks ? owner : null;
}

/**
 * A gate stricter than the edition rule: it refuses every workspace outside
 * the audit edition. The ownership map test holds two things from the code:
 * `refusal` (the comparison and the throw it guards, together) is inside the
 * body of `inFunction` in `refusedIn`, and every function in `entries` makes
 * `call` in its own body. Run-time behaviour is the usecase's own suite: for
 * the Client's context `client-server-gates.test.ts`, for the others the
 * usecase test named in `docs/inflect-business/ownership-map.md`.
 *
 * `scope: 'route'` gates every method of a route whose code matches
 * `reaches` (for a page: the page, and every `layout.tsx` and `load.ts` above
 * it). `scope: 'method'` gates only a method whose handler matches.
 *
 * `routeless` names why a gate refuses no route today: a panel of a page both
 * products open. Its refusal is held as the others' are, and a route handler
 * that starts calling it is read as refused at once.
 */
export interface AuditOnlyGate {
    readonly name: string;
    readonly refusedIn: string;
    readonly inFunction: string;
    readonly refusal: RegExp;
    /** Functions in `refusedIn` that must make `call`; empty when `inFunction` is the entry. */
    readonly entries: readonly string[];
    readonly call: string;
    readonly scope: 'route' | 'method';
    readonly reaches: RegExp;
    readonly routeless?: string;
}

/** The refusal in the per-file pattern of the evidence-request usecases (`assertInEdition`). */
const REFUSES_OUTSIDE_AUDIT_EDITION =
    /\(await readTenantEdition\(\{ tenantId: ctx\.tenantId \}\)\) !== 'AUDIT'\)\s*\{\s*throw forbidden\(NOT_IN_EDITION/;

/** One of decision 168's evidence-request features: every entry asks `assertInEdition` in its own file. */
function requestFeatureGate(
    gate: Pick<AuditOnlyGate, 'name' | 'refusedIn' | 'entries' | 'scope' | 'reaches' | 'routeless'>,
): AuditOnlyGate {
    return { inFunction: 'assertInEdition', refusal: REFUSES_OUTSIDE_AUDIT_EDITION, call: 'await assertInEdition(ctx)', ...gate };
}

export const AUDIT_EDITION_ONLY_GATES: readonly AuditOnlyGate[] = [
    {
        name: 'getClientCtx',
        refusedIn: 'src/app-layer/context.ts',
        inFunction: 'refuseOutsideAuditEdition',
        refusal: /edition !== 'AUDIT'\)\s*\{\s*throw forbidden\(NOT_IN_EDITION/,
        entries: ['getClientCtx'],
        call: 'refuseOutsideAuditEdition(await readTenantEdition(',
        scope: 'route',
        reaches: /\bgetClientCtx\b/,
    },
    {
        name: 'client-people',
        refusedIn: 'src/app-layer/usecases/client-people.ts',
        inFunction: 'assertAuditEdition',
        refusal: /\(await readTenantEdition\(\{ tenantId: ctx\.tenantId \}\)\) !== 'AUDIT'\)\s*\{\s*throw forbidden\(NOT_IN_EDITION/,
        entries: ['listClientPeople', 'inviteClientPerson', 'setClientLevel'],
        call: 'await assertAuditEdition(ctx)',
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/client-people['"]/,
    },
    {
        name: 'client-file-retention',
        refusedIn: 'src/app-layer/usecases/client-file-retention.ts',
        inFunction: 'assertAuditEdition',
        refusal: /\(await readTenantEdition\(\{ tenantId: ctx\.tenantId \}\)\) !== 'AUDIT'\)\s*\{\s*throw forbidden\(NOT_IN_EDITION/,
        entries: ['getClientFileRetention', 'setClientFileRetention'],
        call: 'await assertAuditEdition(ctx)',
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/client-file-retention['"]/,
    },
    {
        name: 'firm-client-team',
        refusedIn: 'src/app-layer/usecases/firm-client-team.ts',
        inFunction: 'assertMayManageClientTeam',
        refusal: /ctx\.edition !== 'AUDIT'\)\s*\{\s*throw forbidden\(NOT_IN_EDITION/,
        entries: ['listClientTeam', 'assignStaffToClient', 'unassignStaffFromClient'],
        call: 'assertMayManageClientTeam(ctx)',
        scope: 'method',
        reaches: /\b(listClientTeam|assignStaffToClient|unassignStaffFromClient)\(/,
    },
    {
        name: 'firm-request-fields',
        refusedIn: 'src/app-layer/usecases/firm-request-fields.ts',
        inFunction: 'assertAuditFirm',
        refusal: /ctx\.edition !== 'AUDIT'\)\s*\{\s*throw forbidden\(NOT_IN_EDITION/,
        entries: [
            'getFirmRequestFields',
            'nameFirmRequestField',
            'addFirmRequestFieldValue',
            'renameFirmRequestFieldValue',
            'setFirmRequestFieldValueRetired',
        ],
        call: 'assertAuditFirm(ctx)',
        scope: 'method',
        reaches:
            /\b(getFirmRequestFields|nameFirmRequestField|addFirmRequestFieldValue|renameFirmRequestFieldValue|setFirmRequestFieldValueRetired)\(/,
    },
    {
        name: 'copyEvidenceRequestsForward',
        refusedIn: 'src/app-layer/usecases/audit-evidence-requests.ts',
        inFunction: 'copyEvidenceRequestsForward',
        refusal: /\(await readTenantEdition\(\{ tenantId: ctx\.tenantId \}\)\) !== 'AUDIT'\)\s*\{\s*throw forbidden\(NOT_IN_EDITION/,
        entries: [],
        call: '',
        scope: 'method',
        reaches: /\bcopyEvidenceRequestsForward\(/,
    },
    {
        name: 'evidence-request-find-replace',
        refusedIn: 'src/app-layer/usecases/audit-evidence-requests.ts',
        inFunction: 'assertReplaceOffered',
        refusal: /\(await readTenantEdition\(\{ tenantId: ctx\.tenantId \}\)\) !== 'AUDIT'\)\s*\{\s*throw forbidden\(NOT_IN_EDITION/,
        entries: ['previewEvidenceRequestReplace', 'replaceInEvidenceRequests'],
        call: 'await assertReplaceOffered(ctx, input.auditId)',
        scope: 'method',
        reaches: /\b(previewEvidenceRequestReplace|replaceInEvidenceRequests)\(/,
    },
    {
        name: 'setRequestStatusBells',
        refusedIn: 'src/app-layer/usecases/request-status-bells.ts',
        inFunction: 'setRequestStatusBells',
        refusal: /\(await readTenantEdition\(\{ tenantId: ctx\.tenantId \}\)\) !== 'AUDIT'\)\s*\{\s*throw notFound\(/,
        entries: [],
        call: '',
        scope: 'method',
        reaches: /\bsetRequestStatusBells\(/,
    },
    requestFeatureGate({
        name: 'audit-datasets',
        refusedIn: 'src/app-layer/usecases/audit-datasets.ts',
        entries: ['listAuditDatasets', 'getAuditDataset', 'getDatasetAccess', 'listAuditDatasetLines', 'deleteAuditDataset', 'removeAuditDatasetLines'],
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/audit-datasets['"]/,
    }),
    requestFeatureGate({
        name: 'audit-inventory',
        refusedIn: 'src/app-layer/usecases/audit-inventory.ts',
        entries: ['assertInventoryAccess', 'getInventoryReadiness', 'listInventoryItems', 'getInventoryFacets', 'getInventoryItem'],
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/audit-inventory['"]/,
    }),
    requestFeatureGate({
        name: 'audit-inventory-ledger',
        refusedIn: 'src/app-layer/usecases/audit-inventory-ledger.ts',
        entries: ['listLedgerBalances', 'recordLedgerBalance'],
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/audit-inventory-ledger['"]/,
    }),
    requestFeatureGate({
        name: 'audit-inventory-counts',
        refusedIn: 'src/app-layer/usecases/audit-inventory-counts.ts',
        entries: ['listInventoryCounts', 'getInventoryCount', 'listInventoryPlaces', 'startInventoryCount', 'setInventoryCountAside'],
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/audit-inventory-counts['"]/,
    }),
    requestFeatureGate({
        name: 'audit-inventory-counting',
        refusedIn: 'src/app-layer/usecases/audit-inventory-counting.ts',
        entries: ['getInventoryCountSheet', 'recordInventoryEntry', 'addInventoryLine', 'recordInventoryPlace'],
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/audit-inventory-counting['"]/,
    }),
    requestFeatureGate({
        name: 'audit-inventory-count-print',
        refusedIn: 'src/app-layer/usecases/audit-inventory-count-print.ts',
        entries: ['printInventoryCount'],
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/audit-inventory-count-print['"]/,
    }),
    requestFeatureGate({
        name: 'audit-inventory-count-results',
        refusedIn: 'src/app-layer/usecases/audit-inventory-count-results.ts',
        entries: ['getInventoryCountResults', 'decideInventoryDifference', 'concludeInventoryCount', 'reviewInventoryCount'],
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/audit-inventory-count-results['"]/,
    }),
    requestFeatureGate({
        name: 'audit-inventory-count-evidence',
        refusedIn: 'src/app-layer/usecases/audit-inventory-count-evidence.ts',
        entries: ['attachInventoryEvidence', 'detachInventoryEvidence'],
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/audit-inventory-count-evidence['"]/,
    }),
    requestFeatureGate({
        name: 'audit-inventory-count-export',
        refusedIn: 'src/app-layer/usecases/audit-inventory-count-export.ts',
        entries: ['exportInventoryCount'],
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/audit-inventory-count-export['"]/,
    }),
    requestFeatureGate({
        name: 'audit-inventory-runs',
        refusedIn: 'src/app-layer/usecases/audit-inventory-runs.ts',
        entries: ['listInventoryRuns', 'getInventoryRun', 'listInventoryResults', 'makeInventoryRun', 'setInventoryRunAside'],
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/audit-inventory-runs['"]/,
    }),
    requestFeatureGate({
        name: 'audit-inventory-run-judgement',
        refusedIn: 'src/app-layer/usecases/audit-inventory-run-judgement.ts',
        entries: ['decideInventoryResult', 'concludeInventoryRun', 'reviewInventoryRun', 'decideAgeingResult', 'concludeAgeingRun', 'reviewAgeingRun', 'decideComparisonResult', 'concludeComparisonRun', 'reviewComparisonRun'],
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/audit-inventory-run-judgement['"]/,
    }),
    requestFeatureGate({
        name: 'audit-inventory-ageing',
        refusedIn: 'src/app-layer/usecases/audit-inventory-ageing.ts',
        entries: ['listAgeingRuns', 'getAgeingRun', 'listAgeingResults', 'makeAgeingRun', 'setAgeingRunAside'],
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/audit-inventory-ageing['"]/,
    }),
    requestFeatureGate({
        name: 'audit-inventory-margin',
        refusedIn: 'src/app-layer/usecases/audit-inventory-margin.ts',
        entries: ['listMarginRuns', 'getMarginRun', 'listMarginResults', 'makeMarginRun', 'setMarginRunAside'],
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/audit-inventory-margin['"]/,
    }),
    requestFeatureGate({
        name: 'audit-inventory-margin-compare',
        refusedIn: 'src/app-layer/usecases/audit-inventory-margin-compare.ts',
        entries: ['listMarginComparisons', 'compareMarginRuns'],
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/audit-inventory-margin-compare['"]/,
    }),
    requestFeatureGate({
        name: 'audit-inventory-margin-export',
        refusedIn: 'src/app-layer/usecases/audit-inventory-margin-export.ts',
        entries: ['exportMarginRun'],
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/audit-inventory-margin-export['"]/,
    }),
    requestFeatureGate({
        name: 'audit-inventory-margin-print',
        refusedIn: 'src/app-layer/usecases/audit-inventory-margin-print.ts',
        entries: ['printMarginRun'],
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/audit-inventory-margin-print['"]/,
    }),
    requestFeatureGate({
        name: 'audit-inventory-ageing-export',
        refusedIn: 'src/app-layer/usecases/audit-inventory-ageing-export.ts',
        entries: ['exportAgeingRun'],
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/audit-inventory-ageing-export['"]/,
    }),
    requestFeatureGate({
        name: 'audit-inventory-comparison',
        refusedIn: 'src/app-layer/usecases/audit-inventory-comparison.ts',
        entries: ['listComparisonRuns', 'getComparisonRun', 'listComparisonResults', 'makeComparisonRun', 'setComparisonRunAside'],
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/audit-inventory-comparison['"]/,
    }),
    requestFeatureGate({
        name: 'audit-inventory-cutoff',
        refusedIn: 'src/app-layer/usecases/audit-inventory-cutoff.ts',
        entries: ['listCutoffTests', 'getCutoffTest', 'listCutoffDocuments', 'findCutoffDocument', 'makeCutoffTest', 'setCutoffTestAside', 'recordCutoffCheck', 'concludeCutoffTest', 'reviewCutoffTest'],
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/audit-inventory-cutoff['"]/,
    }),
    requestFeatureGate({
        name: 'audit-inventory-follow-ups',
        refusedIn: 'src/app-layer/usecases/audit-inventory-follow-ups.ts',
        entries: ['raiseInventoryFollowUp', 'listInventoryFollowUps'],
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/audit-inventory-follow-ups['"]/,
    }),
    requestFeatureGate({
        name: 'audit-inventory-comparison-export',
        refusedIn: 'src/app-layer/usecases/audit-inventory-comparison-export.ts',
        entries: ['exportComparisonRun'],
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/audit-inventory-comparison-export['"]/,
    }),
    requestFeatureGate({
        name: 'audit-inventory-run-export',
        refusedIn: 'src/app-layer/usecases/audit-inventory-run-export.ts',
        entries: ['exportInventoryRun'],
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/audit-inventory-run-export['"]/,
    }),
    requestFeatureGate({
        name: 'audit-dataset-summaries',
        refusedIn: 'src/app-layer/usecases/audit-dataset-summaries.ts',
        entries: ['summariseAuditDatasetAgain'],
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/audit-dataset-summaries['"]/,
    }),
    requestFeatureGate({
        name: 'audit-dataset-import',
        refusedIn: 'src/app-layer/usecases/audit-dataset-import.ts',
        entries: ['listImportSources', 'previewImport', 'startImport', 'listDatasetRefusals', 'exportDatasetRefusals'],
        // GET and POST of one route file are two usecases' (`audits/datasets`).
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/audit-dataset-import['"]/,
    }),
    requestFeatureGate({
        name: 'evidence-request-relations',
        refusedIn: 'src/app-layer/usecases/evidence-request-relations.ts',
        entries: ['listRelatedRequests', 'linkRelatedRequest', 'unlinkRelatedRequest'],
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/evidence-request-relations['"]/,
    }),
    requestFeatureGate({
        name: 'evidence-request-notes',
        refusedIn: 'src/app-layer/usecases/evidence-request-notes.ts',
        entries: ['listRequestNotes', 'addRequestNote', 'editRequestNote', 'deleteRequestNote'],
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/evidence-request-notes['"]/,
    }),
    requestFeatureGate({
        name: 'evidence-request-templates',
        refusedIn: 'src/app-layer/usecases/evidence-request-templates.ts',
        entries: ['listRequestTemplates', 'downloadRequestTemplate', 'addRequestTemplate', 'removeRequestTemplate', 'assertMayEnterTemplateDoor'],
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/evidence-request-templates['"]/,
    }),
    requestFeatureGate({
        name: 'evidence-request-tags',
        refusedIn: 'src/app-layer/usecases/evidence-request-tags.ts',
        entries: ['addRequestTag', 'removeRequestTag', 'listWorkspaceRequestTags'],
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/evidence-request-tags['"]/,
    }),
    requestFeatureGate({
        name: 'evidence-request-bell',
        refusedIn: 'src/app-layer/usecases/evidence-request-bells.ts',
        entries: ['getEvidenceRequestBell', 'setEvidenceRequestBell'],
        scope: 'route',
        reaches: /@\/app-layer\/usecases\/evidence-request-bells['"]/,
    }),
    requestFeatureGate({
        name: 'evidence-request-export',
        refusedIn: 'src/app-layer/usecases/evidence-request-export.ts',
        entries: ['exportEvidenceRequestsWorkbook'],
        scope: 'method',
        reaches: /\bexportEvidenceRequestsWorkbook\(/,
    }),
    requestFeatureGate({
        name: 'evidence-request-my-day',
        refusedIn: 'src/app-layer/usecases/evidence-request-my-day.ts',
        entries: ['getMyDay'],
        scope: 'method',
        reaches: /\bgetMyDay\(/,
        routeless: 'The request list page asks for it only in the audit edition, and opens in both.',
    }),
    // On create and edit the same refusal guards fields, not the route: a
    // plain request is both products', so those rows stay ADMIT.
    requestFeatureGate({
        name: 'evidence-request-release',
        refusedIn: 'src/app-layer/usecases/audit-evidence-requests.ts',
        entries: ['setEvidenceRequestRelease', 'createEvidenceRequest', 'updateEvidenceRequest'],
        scope: 'method',
        reaches: /\bsetEvidenceRequestRelease\(/,
    }),
    requestFeatureGate({
        name: 'evidence-request-restrictions',
        refusedIn: 'src/app-layer/usecases/audit-evidence-requests.ts',
        entries: ['setEvidenceRequestRestrictions'],
        scope: 'method',
        reaches: /\bsetEvidenceRequestRestrictions\(/,
    }),
];

/**
 * Roles whose every writer refuses outside the audit edition, so no legacy
 * Compliance workspace can hold one, though the Compliance edition admits
 * every role. The Client's writers are the Client people usecase (the
 * invitation) and the redemption in `tenant-invites.ts`
 * (`tests/unit/client-role-writers.test.ts` is the census of writers).
 */
export const AUDIT_EDITION_ONLY_ROLES: Readonly<
    Record<string, readonly { refusedIn: string; inFunction: string; refusal: RegExp }[]>
> = {
    CLIENT: [
        {
            refusedIn: 'src/app-layer/usecases/client-people.ts',
            inFunction: 'assertAuditEdition',
            refusal: /\(await readTenantEdition\(\{ tenantId: ctx\.tenantId \}\)\) !== 'AUDIT'\)\s*\{\s*throw forbidden\(NOT_IN_EDITION/,
        },
        {
            refusedIn: 'src/app-layer/usecases/tenant-invites.ts',
            inFunction: 'finalizeInviteRedemption',
            refusal: /\(await readTenantEdition\(\{ tenantId: invite\.tenantId \}\)\) !== 'AUDIT'\)\s*\{\s*throw new ConflictError\(/,
        },
        {
            refusedIn: 'src/app-layer/usecases/tenant-invites.ts',
            inFunction: 'redeemPendingInvitesByEmail',
            refusal: /invite\.role === CLIENT\)\s*\{\s*if \(editionOf\.get\(invite\.tenantId\) !== 'AUDIT'\) continue;/,
        },
    ],
};

/**
 * Every file under `src/` (outside `src/lib/edition/`) that reads the product
 * edition, classified. The ownership map test holds this equal to the files
 * on disk, so nothing can start deciding by the edition, a new audit-only
 * refusal included, without somebody deciding whether it moves a baseline row.
 *
 *   GATE       refuses outside the audit edition: an AUDIT_EDITION_ONLY_GATES entry
 *   ROLE       decides which roles an edition holds, writes or labels as permitted
 *   DOOR       a side door's refusal (`edition-side-doors.ts`)
 *   RULE       applies or carries the edition rule the baseline reads
 *   NARROWS    refuses inside the audit edition beyond the rule: a row stays an upper bound
 *   BEHAVIOUR  changes wording, branding or what an act does, not who reaches it
 */
export type EditionReaderKind = 'GATE' | 'ROLE' | 'DOOR' | 'RULE' | 'NARROWS' | 'BEHAVIOUR';
const reader = (kind: EditionReaderKind, reason: string) => ({ kind, reason });
export const EDITION_READERS: Readonly<Record<string, { kind: EditionReaderKind; reason: string }>> = {
    'src/app-layer/ai/risk-assessment/feature-gate.ts': reader('NARROWS', 'AI features are refused in the audit edition'),
    'src/app-layer/context-system.ts': reader('NARROWS', 'A job finishing what a Client sent (uploads in pieces) acts as that Client only in an audit edition workspace'),
    'src/app-layer/context.ts': reader('GATE', 'getClientCtx; the other builders apply the rule'),
    'src/app-layer/notifications/processOutbox.ts': reader('BEHAVIOUR', "An audit firm's workspace email links to the audit domain (Infleqt Audit 5a)"),
    'src/app-layer/notifications/settings.ts': reader('BEHAVIOUR', 'Default sender name and address'),
    'src/app-layer/notifications/evidence-request-bells.ts': reader('BEHAVIOUR', 'A stored per-request bell choice counts only in the audit edition; elsewhere nobody is offered the switch'),
    'src/app-layer/types.ts': reader('RULE', 'Carries the edition on the organization context'),
    'src/app-layer/usecases/a2a-agent-card.ts': reader('DOOR', 'a2a'),
    'src/app-layer/usecases/a2a-host-consumer-token.ts': reader('DOOR', 'a2a'),
    'src/app-layer/usecases/a2a-inbound.ts': reader('DOOR', 'a2a'),
    'src/app-layer/usecases/agent-365-messages.ts': reader('DOOR', 'agent365-message'),
    'src/app-layer/usecases/audit-evidence-requests.ts': reader('GATE', 'Copying requests forward, find and replace, release dates and the client restrictions, audit edition only; the list, page and form are both products’, and leave out elsewhere what decision 168 keeps to it'),
    'src/app-layer/usecases/client-file-retention.ts': reader('GATE', 'The period client files are kept for, audit edition only; an acceptance elsewhere dates nothing'),
    'src/app-layer/usecases/client-people.ts': reader('GATE', 'Client people, audit edition only'),
    'src/app-layer/usecases/custom-roles.ts': reader('ROLE', 'A custom role is based only on a role the edition admits'),
    'src/app-layer/usecases/entra-grant-auth.ts': reader('DOOR', 'integration-inbound'),
    'src/app-layer/usecases/audit-inventory.ts': reader('GATE', 'The inventory register of an audit (Infleqt Audit 7a) is the audit edition’s; every entry refuses elsewhere'),
    'src/app-layer/usecases/audit-inventory-ledger.ts': reader('GATE', 'The balance of the client’s inventory accounts (Infleqt Audit 7a) is the audit edition’s; every entry refuses elsewhere'),
    'src/app-layer/usecases/audit-inventory-counts.ts': reader('GATE', 'The auditor’s test counts (Infleqt Audit 7b) are the audit edition’s; every entry refuses elsewhere'),
    'src/app-layer/usecases/audit-inventory-counting.ts': reader('GATE', 'What is counted in the store (Infleqt Audit 7b) is the audit edition’s; every entry refuses elsewhere'),
    'src/app-layer/usecases/audit-inventory-count-print.ts': reader('GATE', 'The printed count sheet (Infleqt Audit 7b) is the audit edition’s; its one entry refuses elsewhere'),
    'src/app-layer/usecases/audit-inventory-count-results.ts': reader('GATE', 'What a test count found (Infleqt Audit 7b-2) is the audit edition’s; every entry refuses elsewhere'),
    'src/app-layer/usecases/audit-inventory-count-evidence.ts': reader('GATE', 'The evidence of a test count (Infleqt Audit 7b-2) is the audit edition’s; both entries refuse elsewhere'),
    'src/app-layer/usecases/audit-inventory-count-export.ts': reader('GATE', 'A test count as an Excel file (Infleqt Audit 7b-2) is the audit edition’s; its one entry refuses elsewhere'),
    'src/app-layer/usecases/audit-inventory-runs.ts': reader('GATE', 'The calculations over a client’s whole stock list (Infleqt Audit 7c) are the audit edition’s; every entry refuses elsewhere'),
    'src/app-layer/usecases/audit-inventory-run-judgement.ts': reader('GATE', 'What the auditor makes of a calculation (Infleqt Audit 7c) is the audit edition’s; every entry refuses elsewhere'),
    'src/app-layer/usecases/audit-inventory-ageing.ts': reader('GATE', 'Slow-moving and obsolete stock (Infleqt Audit 7d) is the audit edition’s; every entry refuses elsewhere'),
    'src/app-layer/usecases/audit-inventory-margin.ts': reader('GATE', 'Margin per product and period (Infleqt Audit 8a) is the audit edition’s; every entry refuses elsewhere'),
    'src/app-layer/usecases/audit-inventory-margin-export.ts': reader('GATE', 'A margin as a spreadsheet (Infleqt Audit 8e) is the audit edition’s; every entry refuses elsewhere'),
    'src/app-layer/usecases/audit-inventory-margin-print.ts': reader('GATE', 'A margin’s profitability report (Infleqt Audit 8e) is the audit edition’s; every entry refuses elsewhere'),
    'src/app-layer/usecases/audit-inventory-margin-compare.ts': reader('GATE', 'A margin beside an earlier year’s (Infleqt Audit 8d) is the audit edition’s; every entry refuses elsewhere'),
    'src/app-layer/usecases/audit-inventory-ageing-export.ts': reader('GATE', 'An ageing as an Excel file (Infleqt Audit 7d) is the audit edition’s; its one entry refuses elsewhere'),
    'src/app-layer/usecases/audit-inventory-comparison.ts': reader('GATE', 'A count brought to another day (Infleqt Audit 7e) is the audit edition’s; every entry refuses elsewhere'),
    'src/app-layer/usecases/audit-inventory-cutoff.ts': reader('GATE', 'A cut-off test (Infleqt Audit 7e) is the audit edition’s; every entry refuses elsewhere'),
    'src/app-layer/usecases/audit-inventory-follow-ups.ts': reader('GATE', 'A finding or a request raised from inventory exceptions (Infleqt Audit 7f) is the audit edition’s; every entry refuses elsewhere'),
    'src/app-layer/usecases/audit-inventory-comparison-export.ts': reader('GATE', 'A comparison as an Excel file (Infleqt Audit 7e) is the audit edition’s; its one entry refuses elsewhere'),
    'src/app-layer/usecases/audit-inventory-run-export.ts': reader('GATE', 'A calculation as an Excel file (Infleqt Audit 7c) is the audit edition’s; its one entry refuses elsewhere'),
    'src/app-layer/usecases/audit-datasets.ts': reader('GATE', 'Client data imported for an audit (Infleqt Audit 6a) is the audit edition’s; every entry refuses elsewhere'),
    'src/app-layer/usecases/audit-dataset-summaries.ts': reader('GATE', 'Having the summaries of imported client data made again (Infleqt Audit 6d) is the audit edition’s'),
    'src/app-layer/usecases/audit-dataset-import.ts': reader('GATE', 'Importing a client’s file into an audit (Infleqt Audit 6b) is the audit edition’s; every entry refuses elsewhere'),
    'src/app-layer/services/audit-dataset-end.ts': reader('BEHAVIOUR', 'An import asks the edition again when it runs and when it ends (Infleqt Audit 6b, 6c); in a workspace that left it, it ends by name and tells nobody'),
    'src/app-layer/usecases/evidence-request-relations.ts': reader('GATE', 'Related evidence requests (Infleqt Audit 4Uo) are the audit edition’s; every entry refuses elsewhere'),
    'src/app-layer/usecases/evidence-request-export.ts': reader('GATE', 'The auditors’ Excel export (Infleqt Audit 4Un), audit edition only; the CSV is both products’'),
    'src/app-layer/usecases/evidence-request-notes.ts': reader('GATE', 'The firm’s notes on a request (Infleqt Audit 4Ue), audit edition only'),
    'src/app-layer/usecases/evidence-request-templates.ts': reader('GATE', 'Template files on a request (Infleqt Audit 4Uf), audit edition only'),
    'src/app-layer/usecases/evidence-request-tags.ts': reader('GATE', 'The firm’s tags on a request (Infleqt Audit 4Uh), audit edition only'),
    'src/app-layer/usecases/evidence-request-bells.ts': reader('GATE', 'A person’s bell for one request (Infleqt Audit 4Uk), audit edition only'),
    'src/app-layer/usecases/task-reminders.ts': reader('BEHAVIOUR', 'An audit firm holds no module, and its My day still follows the person’s time zone, so the setting is offered there'),
    'src/app-layer/usecases/evidence-request-my-day.ts': reader('GATE', 'An auditor’s My Day (Infleqt Audit 4Ud), audit edition only'),
    'src/app-layer/usecases/evidence-requestee-eligibility.ts': reader('NARROWS', 'Only a Client is asked an evidence request in the audit edition'),
    'src/app-layer/usecases/firm-client-team.ts': reader('GATE', 'Client team assignment, audit edition only'),
    'src/app-layer/usecases/firm-request-fields.ts': reader('GATE', 'The firm request fields (Infleqt Audit 4Ug), audit edition only'),
    'src/app-layer/usecases/firm-dashboard.ts': reader('BEHAVIOUR', 'The firm dashboard figures (Infleqt Audit 4b); its one caller is the audit-edition organization home, and it refuses any other organization as a backstop'),
    'src/app-layer/usecases/notification.ts': reader('RULE', 'Hides a notification whose link the rule refuses'),
    'src/app-layer/usecases/org-invites.ts': reader('ROLE', 'Which organization roles an invitation carries'),
    'src/app-layer/usecases/org-members.ts': reader('BEHAVIOUR', 'An audit firm leaver hands clients over on removal'),
    'src/app-layer/usecases/org-module-grants.ts': reader('RULE', 'An audit-edition organization is refused a CRM or ERP grant (U16, proposed answer)'),
    'src/app-layer/usecases/module-subscriptions.ts': reader('RULE', 'An audit-edition organization is refused a CRM, ERP or Business subscription, as it is refused a grant (U16, proposed answer)'),
    'src/lib/server/org-modules.server.ts': reader('NARROWS', 'The organization’s module switcher lists only the module pages the edition admits (`moduleFlagsAdmittedByEdition`)'),
    'src/app-layer/usecases/org-product-edition.ts': reader('RULE', 'The one writer of the edition'),
    'src/app-layer/usecases/peer-invitations.ts': reader('DOOR', 'a2a'),
    'src/app-layer/usecases/request-status-bells.ts': reader('GATE', 'The status bell switch, audit edition only'),
    'src/app-layer/jobs/compliance-posture-summary.ts': reader('BEHAVIOUR', 'The daily posture summary is not sent for an audit firm\'s client'),
    'src/app-layer/usecases/compliance-posture.ts': reader('BEHAVIOUR', 'An audit edition workspace\'s posture summary is written by the local stub, never an external model'),
    'src/app-layer/jobs/client-request-digest.ts': reader('NARROWS', 'The Monday summary goes only to Clients in an audit edition workspace'),
    'src/app-layer/jobs/data-lifecycle.ts': reader('NARROWS', 'Client files past the period, in audit-edition workspaces only'),
    'src/app-layer/jobs/evidence-request-release.ts': reader('BEHAVIOUR', 'What the bell for a release that was not done says: the reason is on the page only in the audit edition. The release itself asks no edition'),
    'src/app-layer/usecases/search.ts': reader('RULE', 'Drops a search hit whose link the rule refuses'),
    'src/app-layer/usecases/sso.ts': reader('ROLE', 'JIT provisioning refuses a role outside the edition'),
    'src/app-layer/usecases/tenant-admin.ts': reader('ROLE', 'A member is given only a role the edition admits'),
    'src/app-layer/usecases/tenant-invites.ts': reader('ROLE', 'Client invitations redeem only in the audit edition'),
    'src/app-layer/usecases/webhook-processor.ts': reader('DOOR', 'integration-inbound'),
    'src/app-layer/usecases/workflow-runs.ts': reader('DOOR', 'agent-run'),
    'src/app/api/admin/organizations/[slug]/edition/route.ts': reader('RULE', "The platform operator's route to the edition writer"),
    'src/app/api/auth/forgot-password/route.ts': reader('BEHAVIOUR', 'Email branding by host'),
    'src/app/api/auth/passkey-phone/open/route.ts': reader('BEHAVIOUR', 'The product name the phone shows beside a new passkey'),
    'src/app/api/auth/register/route.ts': reader('BEHAVIOUR', 'Email branding by host'),
    'src/app/api/auth/ui-config/route.ts': reader('BEHAVIOUR', 'Sign-in branding by host'),
    'src/app/api/auth/verify-email/resend/route.ts': reader('BEHAVIOUR', 'Email branding by host'),
    'src/app/api/integrations/agent-365/work-iq/callback/route.ts': reader('DOOR', 'integration-inbound'),
    'src/app/api/integrations/mcp-server/callback/route.ts': reader('DOOR', 'integration-inbound'),
    'src/app/api/integrations/orangehrm/callback/route.ts': reader('DOOR', 'integration-inbound'),
    'src/app/api/integrations/sharepoint/callback/route.ts': reader('DOOR', 'integration-inbound'),
    'src/app/api/integrations/workday/callback/route.ts': reader('DOOR', 'integration-inbound'),
    'src/app/api/org/[orgSlug]/invites/route.ts': reader('ROLE', 'Passes the firm role for an audit-edition invitation'),
    'src/app/api/t/[tenantSlug]/security/mfa/enroll/passkey/start/route.ts': reader('BEHAVIOUR', 'The product name the browser shows beside a new passkey'),
    'src/app/api/webhooks/sharepoint/route.ts': reader('DOOR', 'integration-inbound'),
    'src/app/invite/[token]/page.tsx': reader('BEHAVIOUR', 'Role label'),
    'src/app/invite/org/[token]/page.tsx': reader('BEHAVIOUR', 'Role label'),
    'src/app/login/page.tsx': reader('BEHAVIOUR', 'Sign-in branding'),
    'src/app/manifest.webmanifest/route.ts': reader('BEHAVIOUR', 'The app\'s name on a home screen, and no shortcut into a module in the audit edition'),
    'src/app/no-tenant/page.tsx': reader('BEHAVIOUR', 'On the audit address, offers audit firms and clients only'),
    'src/app/org/[orgSlug]/(app)/audit/AuditLogTable.tsx': reader('BEHAVIOUR', 'Labels'),
    'src/app/org/[orgSlug]/(app)/members/MembersTable.tsx': reader('BEHAVIOUR', 'Role label'),
    'src/app/org/[orgSlug]/(app)/settings/FirmDetailsCard.tsx': reader('BEHAVIOUR', 'Brand name'),
    'src/app/org/[orgSlug]/(app)/settings/page.tsx': reader('BEHAVIOUR', 'Renders the firm variant'),
    'src/app/org/[orgSlug]/(app)/tenants/new/page.tsx': reader('BEHAVIOUR', 'Renders the firm variant'),
    'src/app/org/[orgSlug]/(app)/page.tsx': reader('BEHAVIOUR', 'An audit firm\'s organization home is the firm dashboard, not the portfolio (Infleqt Audit 4b)'),
    'src/app/org/[orgSlug]/(app)/tenants/page.tsx': reader('BEHAVIOUR', 'Lists clients instead of workspace health'),
    'src/app/org/[orgSlug]/layout.tsx': reader('RULE', 'The organization layout applies editionAdmitsOrgPath'),
    'src/app/t/[tenantSlug]/(app)/admin/members/page.tsx': reader('BEHAVIOUR', 'Role options and labels'),
    'src/app/t/[tenantSlug]/(app)/admin/page.tsx': reader('RULE', 'Hides an admin link the rule refuses'),
    'src/app/t/[tenantSlug]/(app)/dashboard/page.tsx': reader('BEHAVIOUR', 'An audit edition workspace dashboard is the audit dashboard (Infleqt Audit 4a)'),
    'src/app/t/[tenantSlug]/(app)/admin/rbac/page.tsx': reader('BEHAVIOUR', 'Role options and labels'),
    'src/app/t/[tenantSlug]/(app)/admin/roles/page.tsx': reader('BEHAVIOUR', 'Role options and labels'),
    'src/app/t/[tenantSlug]/(app)/admin/security/page.tsx': reader('BEHAVIOUR', 'Shows a firm-only section'),
    'src/app/t/[tenantSlug]/(app)/audits/AuditsClient.tsx': reader('RULE', 'Hides the NIS2 entry the rule refuses'),
    'src/app/t/[tenantSlug]/(app)/audits/readiness/ReadinessOverviewClient.tsx': reader('RULE', 'Neither reads nor shows the NIS2 maturity the rule refuses'),
    'src/app/t/[tenantSlug]/(app)/controls/ControlsClient.tsx': reader('RULE', 'Hides the AI Assist rail, whose page the rule refuses'),
    'src/app/t/[tenantSlug]/(app)/tasks/TasksClient.tsx': reader('RULE', 'Hides the link to the company papers, whose page the rule refuses'),
    'src/app/t/[tenantSlug]/(app)/risks/RisksClient.tsx': reader('RULE', 'Hides the AI Assist rail and the AI systems entry the rule refuses'),
    'src/app/t/[tenantSlug]/(app)/audits/requests/page.tsx': reader('BEHAVIOUR', 'Asks for My Day only in the audit edition; the list opens in both'),
    'src/app/t/[tenantSlug]/(app)/layout.tsx': reader('RULE', 'The (app) layout applies editionAdmitsTenantPath'),
    'src/app/t/[tenantSlug]/client/layout.tsx': reader('BEHAVIOUR', 'The client frame links to the client help guides (Infleqt Audit 5b)'),
    'src/app/t/[tenantSlug]/layout.tsx': reader('RULE', 'Carries the edition to the workspace context'),
    'src/app/tenants/page.tsx': reader('BEHAVIOUR', 'Role label'),
    'src/auth.ts': reader('RULE', 'Puts the edition in the token the edge reads'),
    'src/components/command-palette/use-palette-commands.ts': reader('RULE', 'Hides a command whose link the rule refuses'),
    'src/app/t/[tenantSlug]/(app)/audits/inventory/_components/follow-ups.tsx': reader('BEHAVIOUR', 'Says the server’s NOT_IN_EDITION refusal of a raise in words; the usecase refuses it elsewhere'),
    'src/components/audits/FromInventory.tsx': reader('BEHAVIOUR', 'Reads the way back to the inventory work only in the audit edition; the usecase refuses the read elsewhere'),
    'src/components/evidence-requests/use-audit-request-features.ts': reader('BEHAVIOUR', 'The one question the request screens ask before offering an audit-edition feature; the server refuses each one elsewhere'),
    'src/components/layout/OrgSidebarNav.tsx': reader('RULE', 'Hides navigation the organization rule refuses'),
    'src/components/layout/SidebarNav.tsx': reader('RULE', 'Hides navigation the rule refuses'),
    'src/components/layout/tenant-switcher.tsx': reader('BEHAVIOUR', 'Role label'),
    'src/components/modules/ModuleNavigation.tsx': reader('BEHAVIOUR', "Names the module switcher's own product, GRC or Audit, by edition"),
    'src/components/modules/OrgModuleSwitcher.tsx': reader('BEHAVIOUR', "Names the organization switcher's own product, GRC or Audit, by edition"),
    'src/lib/audit-evidence-requests/firm-fields.ts': reader('BEHAVIOUR', 'A workspace reads its firm\'s request fields (Infleqt Audit 4Ug) only when its organization is an audit firm'),
    'src/lib/auth/device-token-auth.ts': reader('DOOR', 'device-report'),
    'src/lib/auth/email-verification.ts': reader('BEHAVIOUR', 'Email branding'),
    'src/lib/auth/entra-group-sync.ts': reader('ROLE', 'A mapped role outside the edition is left undecided'),
    'src/lib/auth/passkey-host.ts': reader('BEHAVIOUR', 'The audit edition’s own hosts are hosts a passkey may be made for'),
    'src/lib/auth/password-management.ts': reader('BEHAVIOUR', 'Email branding'),
    'src/lib/auth/sign-in-destinations.ts': reader('RULE', "Carries each membership's edition to the sign-in picker"),
    'src/lib/auth/sign-in-origin.ts': reader('BEHAVIOUR', 'A sign-in started on an audit host ends on it (Infleqt Audit 5a)'),
    'src/lib/billing/module-checkout.ts': reader('RULE', "A purchase by card is refused to an audit-edition organization, as the operator's subscription is"),
    'src/lib/billing/module-trial.ts': reader('RULE', "An owner's trial is refused to an audit-edition organization, as the operator's subscription is"),
    'src/lib/email/invite-email.ts': reader('BEHAVIOUR', 'Email branding'),
    'src/lib/http/own-hosts.ts': reader('BEHAVIOUR', 'Reads a host name the way the audit host list does; it asks for no edition'),
    'src/lib/mcp/auth.ts': reader('DOOR', 'mcp'),
    'src/lib/modules/navigation.ts': reader('BEHAVIOUR', "The switcher's own product entry is GRC or Audit by edition"),
    'src/lib/org-context-provider.tsx': reader('RULE', 'Carries the edition to organization pages (wording)'),
    'src/lib/permissions.ts': reader('ROLE', "An audit firm's admins may open clients; the role layer is outside the rows"),
    'src/lib/scim/edition-role.ts': reader('ROLE', 'A SCIM role outside the edition is written as AUDITOR'),
    'src/lib/security/external-assessment-access.ts': reader('DOOR', 'vendor-assessment'),
    'src/lib/server/audit-host.server.ts': reader('RULE', 'Which address a workspace or an organization opens on'),
    'src/lib/server/gate-facts.server.ts': reader('RULE', 'Reads the stored edition with the other facts of a request; `tenant-edition` still says what it means'),
    'src/lib/server/org-context.server.ts': reader('RULE', 'Carries the edition to organization pages'),
    'src/lib/server/tenant-context.server.ts': reader('RULE', 'Carries the edition to workspace pages'),
    'src/lib/tenant-context-provider.tsx': reader('RULE', 'Carries the edition to workspace pages (navigation)'),
    'src/lib/trust-center/agent-visits.ts': reader('DOOR', 'trust-center'),
    'src/lib/trust-center/gated.ts': reader('DOOR', 'trust-center'),
    'src/lib/trust-center/public.ts': reader('DOOR', 'trust-center'),
    'src/middleware.ts': reader('RULE', 'The edge applies the workspace and organization rules'),
};

/**
 * Reading the edition: an import from the edition module, a read of an
 * `edition` or `productEdition` member, its refusal code, a comparison with
 * the audit edition, or an edition hook.
 */
const READS_EDITION =
    /@\/lib\/edition\/|\bproductEdition\b|\.edition\b|\bNOT_IN_EDITION\b|[!=]==\s*'AUDIT'|'AUDIT'\s*[!=]==|\buse\w*Edition\w*\(/;

/** The files `EDITION_READERS` must classify, read off the checkout. */
export function editionReaders(): string[] {
    return repoFiles({ under: 'src', extensions: ['.ts', '.tsx', '.js', '.jsx'] })
        .map(repoRelative)
        .filter((rel) => !rel.startsWith('src/lib/edition/'))
        .filter((rel) => READS_EDITION.test(code(rel)))
        .sort();
}

/** The body of `name` in `rel`: a function declaration, or a `const` one. */
export function bodyOf(rel: string, name: string): string {
    const src = code(rel);
    try {
        return functionBodyOf(src, name);
    } catch {
        return declarationOf(src, name);
    }
}

/** The files whose code a request for this route runs through before the page or handler. */
function scopeFiles(route: RouteOnDisk): string[] {
    if (route.rel.startsWith('(probe)')) return [];
    // A route handler under the page tree renders no layout.
    if (route.surface !== 'page' || !PAGE_FILE.test(route.rel)) return [route.rel];
    const files = [route.rel];
    for (let dir = path.posix.dirname(route.rel); dir.startsWith(`${TENANT_PAGE_TREE}/`); dir = path.posix.dirname(dir)) {
        files.push(`${dir}/layout.tsx`, `${dir}/load.ts`);
    }
    return files;
}

/** The audit-edition-only gates one method of a route passes through. */
export function auditOnlyGatesOf(route: RouteOnDisk, method: string): string[] {
    if (route.rel.startsWith('(probe)')) return [];
    const files = scopeFiles(route);
    return AUDIT_EDITION_ONLY_GATES.filter((g) => {
        if (g.scope === 'route') return files.some((f) => g.reaches.test(code(f)));
        if (method === PAGE_METHOD) return false;
        let handler: string;
        try {
            handler = bodyOf(route.rel, method);
        } catch {
            handler = code(route.rel);
        }
        return g.reaches.test(handler);
    }).map((g) => g.name);
}

function yes(b: boolean): Decision {
    return b ? 'ADMIT' : 'REFUSE';
}

/** What the gates decide for one method of one route on disk, for one profile. */
export function routeDecision(route: RouteOnDisk, profile: Profile, method: string = route.methods[0] ?? PAGE_METHOD): Decision {
    const edition: ProductEdition = coerceEdition(profile.stored);
    const door = route.rel.startsWith('(probe)') ? undefined : sideDoorOf(route.rel);
    if (door) return yes(editionAdmitsSideDoor(edition, door));
    // The module gate (P01.1) is asked before the edition, and no legacy
    // profile holds a CRM or ERP grant.
    if ((route.surface === 'page' || route.surface === 'api') && moduleGateRefusal(route.url, () => false)) {
        return 'REFUSE';
    }
    let decision: Decision;
    switch (route.surface) {
        case 'page':
        case 'api':
            decision = yes(editionAdmitsTenantPath(edition, route.url));
            break;
        case 'flat':
            // A module's own flat route asks the workspace it acts in for the
            // module, and no legacy profile holds one.
            if (moduleSelfGateOf(route)) return 'REFUSE';
            // A flat route that builds no workspace context is not gated by
            // the edition: sign-in, health, the platform operator's key…
            if (!CONTEXT_BUILDERS.test(code(route.rel))) return 'UNGATED';
            decision = yes(editionAdmitsFlatApiPath(edition, route.url));
            break;
        case 'org-page':
        case 'org-api':
            if (!profile.organization) return 'N/A';
            // An organization's module page (P01.4) is the module gate's too,
            // and no legacy organization holds a module.
            if (moduleGateRefusal(route.url, () => false, () => false)) return 'REFUSE';
            decision = yes(editionAdmitsOrgPath(edition, route.url));
            break;
        case 'public':
            // A module's own public page asks the workspace it shows for the
            // module, and no legacy profile holds one.
            if (moduleSelfGateOf(route)) return 'REFUSE';
            return 'UNGATED';
    }
    if (decision === 'ADMIT' && edition !== 'AUDIT' && auditOnlyGatesOf(route, method).length > 0) return 'REFUSE';
    return decision;
}

/**
 * What the gates decide for one method of one route on disk, for a workspace
 * under a Compliance organization in EXPLICIT module mode (P02.1b) holding
 * `held`. The side door is P02.2's and is not decided here (a door route is
 * `N/A`). The module gate admits a module root only by grant; every other
 * tenant or flat path is the explicit policy's (`src/lib/modules/policy.ts`),
 * then the Compliance edition, which admits it, and the gates that refuse
 * outside the audit edition. An organization route is `N/A`: the explicit
 * organization's console is P02.2's.
 */
export function explicitRouteDecision(
    route: RouteOnDisk,
    held: readonly GrantedModuleId[],
    method: string = route.methods[0] ?? PAGE_METHOD,
): Decision {
    const door = route.rel.startsWith('(probe)') ? undefined : sideDoorOf(route.rel);
    if (door) return 'N/A';
    let decision: Decision;
    switch (route.surface) {
        case 'page':
        case 'api': {
            const path = classifyModulePath(route.url);
            if (path.kind === 'module') {
                decision = yes(held.includes(path.module));
                break;
            }
            if (path.kind !== 'outside') return 'REFUSE';
            decision = yes(explicitPolicyAdmitsTenantPath(route.url));
            break;
        }
        case 'flat': {
            const owner = moduleSelfGateOf(route);
            if (owner) {
                decision = yes(held.includes(owner));
                break;
            }
            if (!CONTEXT_BUILDERS.test(code(route.rel))) return 'UNGATED';
            decision = yes(explicitPolicyAdmitsFlatApiPath(route.url));
            break;
        }
        case 'org-page':
        case 'org-api':
            return 'N/A';
        case 'public': {
            const owner = moduleSelfGateOf(route);
            if (!owner) return 'UNGATED';
            decision = yes(held.includes(owner));
            break;
        }
    }
    if (decision === 'ADMIT' && auditOnlyGatesOf(route, method).length > 0) return 'REFUSE';
    return decision;
}

/** What the edition and the role writers decide for one tenant role. */
export function roleDecision(role: string, profile: Profile): Decision {
    const edition = coerceEdition(profile.stored);
    if (edition !== 'AUDIT' && role in AUDIT_EDITION_ONLY_ROLES) return 'REFUSE';
    return yes(editionAdmitsTenantRole(edition, role));
}

/**
 * Synthetic URLs under a reserved root: what the rules say of a path under a
 * module's root that no route serves yet (a page, a nested page, an API). A
 * probe whose template a real route already holds is left out
 * (`reservedProbesOffDisk`): the route's own row says it.
 */
export function reservedProbes(root: string): RouteOnDisk[] {
    const probe = (surface: Surface, tpl: string, url: string, methods: string[]): RouteOnDisk => ({
        surface,
        key: root,
        template: tpl,
        rel: `(probe) ${url}`,
        url,
        methods,
    });
    return [
        probe('page', root, `/t/acme/${root}`, [PAGE_METHOD]),
        probe('page', `${root}/[probe]`, `/t/acme/${root}/probe`, [PAGE_METHOD]),
        probe('api', `${root}/[probe]`, `/api/t/acme/${root}/probe`, ['GET', 'POST']),
    ];
}

/** Every reserved root's probes, less those whose template a route on disk holds. */
export function reservedProbesOffDisk(reservedRoots: readonly string[], population: readonly RouteOnDisk[] = routePopulation()): RouteOnDisk[] {
    const onDisk = new Set(population.map((r) => `${r.surface}:${r.template}`));
    return reservedRoots.flatMap(reservedProbes).filter((p) => !onDisk.has(`${p.surface}:${p.template}`));
}

export interface BaselineRow {
    readonly surface: string;
    readonly key: string;
    readonly method: string;
    readonly id: string;
    readonly decisions: Readonly<Record<ProfileName, Decision>>;
}

export interface ComputedBaseline {
    readonly rows: readonly BaselineRow[];
    /** Templates held by two files (Next.js refuses this; an empty list is expected). */
    readonly duplicates: readonly string[];
    /** Route files that export no method this reader recognises. */
    readonly methodless: readonly string[];
}

/**
 * The legacy access of every method of every route on disk, every reserved
 * root's probes, every side door and every tenant role, for the three
 * profiles.
 */
export function computeLegacyBaseline(reservedRoots: readonly string[], roles: readonly string[]): ComputedBaseline {
    const rows = new Map<string, BaselineRow>();
    const duplicates = new Set<string>();
    const methodless: string[] = [];
    const each = (decide: (p: Profile) => Decision) =>
        Object.fromEntries(LEGACY_PROFILES.map((p) => [p.name, decide(p)])) as Record<ProfileName, Decision>;
    const add = (surface: string, key: string, method: string, decisions: Record<ProfileName, Decision>, rel?: string) => {
        const id = baselineRowId(surface, key, method);
        if (rows.has(id) && rel) duplicates.add(`${id} (${rel})`);
        rows.set(id, { surface, key, method, id, decisions });
    };
    const population = routePopulation();
    for (const route of [...population, ...reservedProbesOffDisk(reservedRoots, population)]) {
        if (route.methods.length === 0) methodless.push(route.rel);
        for (const method of route.methods) {
            add(route.surface, route.template, method, each((p) => routeDecision(route, p, method)), route.rel);
        }
    }
    for (const door of EDITION_SIDE_DOORS) {
        add('door', door, PAGE_METHOD, each((p) => yes(editionAdmitsSideDoor(coerceEdition(p.stored), door))));
    }
    for (const role of roles) add('role', role, PAGE_METHOD, each((p) => roleDecision(role, p)));
    const sorted = [...rows.values()].sort(compareRows);
    return { rows: sorted, duplicates: [...duplicates].sort(), methodless: methodless.sort() };
}

const ID_ORDER = [...SURFACES, 'door', 'role'];
function compareRows(a: BaselineRow, b: BaselineRow): number {
    const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
    return (
        ID_ORDER.indexOf(a.surface) - ID_ORDER.indexOf(b.surface) ||
        cmp(a.key, b.key) ||
        HTTP_METHODS.indexOf(a.method as never) - HTTP_METHODS.indexOf(b.method as never)
    );
}

// ─── The archived file ──────────────────────────────────────────────

export const BASELINE_HEADER = [
    '# Legacy access baseline (docs/inflect-business/ownership-map.md).',
    '# One row per page, per method of each API route, per side door and per tenant',
    '# role: what the gates admit for each legacy workspace profile. ADMIT / REFUSE:',
    '# the side door, the edition rule and the audit-edition-only gates. UNGATED: no',
    '# edition gate decides (own credential or session, or no workspace). N/A: the',
    '# profile has no organization. Generated, never hand-edited:',
    '#   UPDATE_LEGACY_ACCESS_BASELINE=1 npx jest tests/unit/legacy-edition-access-baseline.test.ts',
    '# A pull request that adds or changes a row says why, row by row.',
];

export function serializeBaseline(rows: readonly BaselineRow[]): string {
    const lines = rows.map((r) => [r.surface, r.key, r.method, ...LEGACY_PROFILES.map((p) => r.decisions[p.name])].join('\t'));
    return [
        ...BASELINE_HEADER,
        ['surface', 'key', 'method', ...LEGACY_PROFILES.map((p) => p.name)].join('\t'),
        ...lines,
        '',
    ].join('\n');
}

/** The archived rows, by id. Comment lines and the column header are skipped. */
export function readArchivedBaseline(): Map<string, Record<ProfileName, Decision>> {
    const out = new Map<string, Record<ProfileName, Decision>>();
    const text = fs.readFileSync(path.join(REPO_ROOT, ACCESS_BASELINE_PATH), 'utf8');
    for (const line of text.split('\n')) {
        if (line === '' || line.startsWith('#') || line.startsWith('surface\t')) continue;
        const [surface, key, method, ...values] = line.split('\t');
        out.set(
            baselineRowId(surface, key, method),
            Object.fromEntries(LEGACY_PROFILES.map((p, i) => [p.name, values[i] as Decision])) as Record<
                ProfileName,
                Decision
            >,
        );
    }
    return out;
}

export function writeArchivedBaseline(rows: readonly BaselineRow[]): void {
    fs.writeFileSync(path.join(REPO_ROOT, ACCESS_BASELINE_PATH), serializeBaseline(rows));
}

// ─── Roles, jobs, models ────────────────────────────────────────────

/** The values of the Prisma `Role` enum, read from the schema. */
export function tenantRolesInSchema(): string[] {
    const enums = fs.readFileSync(path.join(REPO_ROOT, 'prisma/schema/enums.prisma'), 'utf8');
    const block = enums.match(/^enum Role \{([\s\S]*?)^\}/m);
    if (!block) return [];
    // A value is a line holding one upper-case identifier, optionally
    // followed by a `//` comment; comment-only and blank lines match nothing.
    return block[1]
        .split('\n')
        .map((l) => l.match(/^\s*([A-Z][A-Z_]*)\s*(?:\/\/|$)/)?.[1])
        .filter((v): v is string => v !== undefined);
}

/** Every model, by the schema file that declares it. */
export function modelsBySchemaFile(): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const rel of repoFiles({ under: 'prisma/schema', extensions: ['.prisma'] }).map(repoRelative)) {
        const text = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
        out.set(
            path.basename(rel),
            [...text.matchAll(/^model\s+(\w+)\s*\{/gm)].map((m) => m[1]),
        );
    }
    return out;
}
