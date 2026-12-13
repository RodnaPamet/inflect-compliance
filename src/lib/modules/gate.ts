/**
 * The module gate (Inflect Business P01.1, decision D3 of
 * `docs/inflect-business/module-contracts.md`).
 *
 * CRM and ERP are reached only by grant. A path under a granted module's root
 * is refused unless the workspace holds that module, in every edition and
 * every policy mode. The gate is asked BEFORE the edition: the Compliance
 * edition admits every tenant path (`editionAdmitsTenantPath`), and every
 * merge deploys to production, so a new root this gate did not know would be
 * live for every Compliance workspace.
 *
 * Pure and client-safe, like `src/lib/edition/edition.ts`: the edge, the
 * context builders, the `(app)` layout and the module layouts all ask this one
 * classification. Whether a workspace HOLDS a module is the caller's input
 * (`src/lib/server/module-grants.server.ts` on the server, the claim-free
 * release flag in `tenant-modules.ts` at the edge), so this file decides only
 * which paths need one.
 *
 * Deny by default, in three ways:
 *   1. A module root is matched case-insensitively and after decoding, so
 *      `/t/acme/CRM` or `/t/acme/%63rm` is judged as `crm`.
 *   2. A tenant or organization path that cannot be decoded, or that decodes
 *      to a `.` or `..` segment, is UNREADABLE and refused: nothing shows it
 *      is outside a module.
 *   3. A module root outside the workspace tree (`/api/crm/…`,
 *      `/api/org/x/erp/…`) is refused for everybody. Module routes live under
 *      `/t/[tenantSlug]/` and `/api/t/[tenantSlug]/`, and a module's
 *      organization pages under `/org/[orgSlug]/` (P01.4), which are pages
 *      only and are judged by the organization's own answer.
 */

/** The modules a workspace reaches only by grant, by the first segment they own. */
export const GRANTED_MODULE_ROOTS = { crm: 'CRM', erp: 'ERP' } as const;
export type GrantedModuleRoot = keyof typeof GRANTED_MODULE_ROOTS;
export type GrantedModuleId = (typeof GRANTED_MODULE_ROOTS)[GrantedModuleRoot];
export const GRANTED_MODULES: readonly GrantedModuleId[] = Object.values(GRANTED_MODULE_ROOTS);

/**
 * The modules a request holds, as the one string the database is told
 * (Inflect Business P02.2a): `runInTenantContext` binds it as
 * `app.held_modules`, which the task engine's row policy `module_visibility`
 * reads, and the list cache keys on it so a list read while a module was held
 * is never served after it is not. Comma-separated, in registry order, and
 * only names the registry knows. Holding nothing is the empty string, which
 * lists nothing: fail closed.
 */
export function heldModulesSetting(held: readonly string[] | null | undefined): string {
    const list = held ?? [];
    return GRANTED_MODULES.filter((m) => list.includes(m)).join(',');
}

/**
 * The module a background job belongs to, read from its name (Inflect Business
 * P02.3): a module's jobs are named `crm-…` / `erp-…` (the boundary checks
 * hold that, and the module registry test holds every such job to its
 * manifest), and any other job is Platform's or the legacy product's. The
 * executor registry asks this before running a job, and refuses a module job
 * for a workspace that does not hold the module.
 */
export function moduleOfJobName(name: string): GrantedModuleId | null {
    for (const [root, id] of Object.entries(GRANTED_MODULE_ROOTS)) {
        if (name.startsWith(`${root}-`)) return id;
    }
    return null;
}

/**
 * The revision of the module access rules this build enforces (Inflect
 * Business P02.3b). Raise it in the change that alters what a grant, an
 * opt-out or a module key admits. Every module event records the revision of
 * the build that wrote it, and a worker of an OLDER build neither publishes
 * nor runs work written under a newer one: during a rolling deploy, or after
 * a worker is restarted on an old image, stale workers stop rather than apply
 * rules they do not know. Recorded with every worker decision.
 */
export const MODULE_POLICY_REVISION = 1;

/** Why a module's job was not run (P02.3). */
export type ModuleJobRefusal =
    /** A module's job always works for one workspace; this one named none. */
    | 'NO_TENANT'
    /** The workspace does not hold the module now: never granted, withdrawn or opted out. */
    | 'MODULE_NOT_HELD'
    /** The work was written under newer module rules than this worker enforces (P02.3b). */
    | 'NEWER_POLICY';

/** The refusal code every server gate uses for a module the workspace does not hold. */
export const MODULE_NOT_GRANTED = 'MODULE_NOT_GRANTED' as const;

/** What a path is, to the module gate. */
export type ModulePath =
    /** Under a granted module's root in the workspace tree. */
    | { readonly kind: 'module'; readonly module: GrantedModuleId; readonly tenantSlug: string; readonly api: boolean }
    /**
     * A page under a granted module's root in the organization console
     * (P01.4): admitted only when the caller says the organization holds the
     * module. An organization API under a module root is `stray`.
     */
    | { readonly kind: 'org-module'; readonly module: GrantedModuleId; readonly orgSlug: string; readonly api: false }
    /** A granted module's root outside the workspace tree: never admitted. */
    | { readonly kind: 'stray'; readonly module: GrantedModuleId; readonly api: boolean }
    /** A tenant or organization path that cannot be read: never admitted. */
    | { readonly kind: 'unreadable'; readonly api: boolean }
    /** Anything else: this gate has nothing to say. */
    | { readonly kind: 'outside' };

function moduleOfSegment(segment: string | undefined): GrantedModuleId | null {
    if (segment === undefined) return null;
    const key = segment.toLowerCase();
    return Object.prototype.hasOwnProperty.call(GRANTED_MODULE_ROOTS, key)
        ? GRANTED_MODULE_ROOTS[key as GrantedModuleRoot]
        : null;
}

/**
 * The segments of `rest` (the part of a path after its prefix), decoded and
 * split again on `/` and `\`, empty segments dropped. `null` when a segment
 * cannot be decoded or decodes to `.` or `..`.
 */
function readSegments(rest: string): string[] | null {
    const out: string[] = [];
    for (const raw of rest.split('/')) {
        let decoded: string;
        try {
            decoded = decodeURIComponent(raw);
        } catch {
            return null;
        }
        for (const part of decoded.split(/[/\\]/)) {
            if (part === '.' || part === '..') return null;
            if (part !== '') out.push(part);
        }
    }
    return out;
}

/** Classify a pathname for the module gate. */
export function classifyModulePath(pathname: string): ModulePath {
    const api = pathname === '/api' || pathname.startsWith('/api/');
    const tenant = pathname.match(/^(?:\/api)?\/t\/([^/]+)(\/.*)?$/);
    if (tenant) {
        const segments = readSegments(tenant[2] ?? '');
        if (segments === null) return { kind: 'unreadable', api };
        const owner = moduleOfSegment(segments[0]);
        return owner ? { kind: 'module', module: owner, tenantSlug: tenant[1], api } : { kind: 'outside' };
    }
    const org = pathname.match(/^(?:\/api)?\/org\/([^/]+)(\/.*)?$/);
    if (org) {
        const segments = readSegments(org[2] ?? '');
        if (segments === null) return { kind: 'unreadable', api };
        const owner = moduleOfSegment(segments[0]);
        if (!owner) return { kind: 'outside' };
        return api ? { kind: 'stray', module: owner, api } : { kind: 'org-module', module: owner, orgSlug: org[1], api: false };
    }
    if (api) {
        const segments = readSegments(pathname.slice('/api'.length));
        if (segments === null) return { kind: 'outside' };
        const owner = moduleOfSegment(segments[0]);
        return owner ? { kind: 'stray', module: owner, api } : { kind: 'outside' };
    }
    return { kind: 'outside' };
}

/**
 * The gate's answer for one path: `null` when it admits (or has nothing to
 * say), otherwise the refusal. `holds(module, tenantSlug)` is the caller's
 * answer to whether the URL's workspace holds the module; it is asked only for
 * a module path, and only for that path's own module. `orgHolds(module,
 * orgSlug)` is the same question for an organization's module page; a caller
 * that does not ask it refuses every such page.
 */
export function moduleGateRefusal(
    pathname: string,
    holds: (module: GrantedModuleId, tenantSlug: string) => boolean,
    orgHolds: (module: GrantedModuleId, orgSlug: string) => boolean = () => false,
): Exclude<ModulePath, { kind: 'outside' }> | null {
    const path = classifyModulePath(pathname);
    if (path.kind === 'outside') return null;
    if (path.kind === 'module' && holds(path.module, path.tenantSlug)) return null;
    if (path.kind === 'org-module' && orgHolds(path.module, path.orgSlug)) return null;
    return path;
}

/**
 * The slugs an allowlist names: comma-separated, trimmed and lower-cased,
 * empty entries dropped. The release flag's reading (U19, decided: pre-release
 * work runs behind flags in production on internal workspaces only); since
 * P02.1 a named workspace also needs its organization's grant. Unset names
 * nobody.
 */
export function moduleTenantAllowlist(raw: string | null | undefined): ReadonlySet<string> {
    return new Set(
        (raw ?? '')
            .split(',')
            .map((s) => s.trim().toLowerCase())
            .filter((s) => s.length > 0),
    );
}

/** The granted module a workspace page or API path is under, or `null`. */
export function moduleOfPathname(pathname: string | null | undefined): GrantedModuleId | null {
    if (!pathname) return null;
    const path = classifyModulePath(pathname.split(/[?#]/)[0]);
    return path.kind === 'module' ? path.module : null;
}

/** The granted module an organization console page is under, or `null`. */
export function orgModuleOfPathname(pathname: string | null | undefined): GrantedModuleId | null {
    if (!pathname) return null;
    const path = classifyModulePath(pathname.split(/[?#]/)[0]);
    return path.kind === 'org-module' ? path.module : null;
}

/** The tenant context's answer for the granted modules. `true` only counts. */
export interface HeldModuleFlags {
    readonly crm?: boolean;
    readonly erp?: boolean;
}

/**
 * The granted modules the workspace holds, in registry order. It lives here,
 * beside the roots, and not with the manifests, because every page's shell and
 * the command palette ask it: reading the manifests for it would put them in
 * every route's first load.
 */
export function heldGrantedModules(flags: HeldModuleFlags | null | undefined): GrantedModuleId[] {
    if (!flags) return [];
    return (Object.keys(GRANTED_MODULE_ROOTS) as GrantedModuleRoot[])
        .filter((root) => flags[root] === true)
        .map((root) => GRANTED_MODULE_ROOTS[root]);
}
