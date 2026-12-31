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
 *   3. A module root outside the workspace and organization trees
 *      (`/api/crm/…`) is refused for everybody. Module routes live under
 *      `/t/[tenantSlug]/` and `/api/t/[tenantSlug]/`, and a module's
 *      organization pages and routes under `/org/[orgSlug]/` (P01.4) and
 *      `/api/org/[orgSlug]/` (P11.3b), which are judged by the organization's
 *      own answer.
 *
 * A module's settings are a section of the one admin console (U24), at
 * `admin/<root>` or `admin/<root>-…` in the workspace tree (Inflect Business
 * P04.2b). Such a path is the module's like its pages are: refused, in every
 * edition and mode, where the workspace does not hold the module. It is
 * classified `module` with `adminSection: true`, so the gates judge it by
 * grant while the shell, which reads `moduleOfPathname`, keeps the console's
 * own navigation there.
 */

/** The modules a workspace reaches only by grant, by the first segment they own. */
export const GRANTED_MODULE_ROOTS = { crm: 'CRM', erp: 'ERP', pm: 'PM' } as const;
export type GrantedModuleRoot = keyof typeof GRANTED_MODULE_ROOTS;
export type GrantedModuleId = (typeof GRANTED_MODULE_ROOTS)[GrantedModuleRoot];
export const GRANTED_MODULES: readonly GrantedModuleId[] = Object.values(GRANTED_MODULE_ROOTS);
/** What a person calls each module, the same in every language, for a stored sentence that takes it as a parameter. */
export const MODULE_NAMES: Readonly<Record<GrantedModuleId, string>> = { CRM: 'CRM', ERP: 'ERP', PM: 'Islestone' };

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
 * The keys, as `<domain>.<key>`, any ONE of which lets a request read a
 * module's rows (Inflect Business P05.1a), or an empty list where holding the
 * module is enough. CRM: `crm.view`. ERP (P25.1a) has two desks, the books and
 * the stockroom, and either reads: `erp_accounting.view` or
 * `erp_inventory.view`. The three after them are what an API key's `write`
 * scope carries on its own: a key that may write ERP's records must see the
 * row it writes, or the row policy refuses the insert it is allowed to make.
 * `erp_hr.manage` is the employment desk's (P22): whoever works a hire's or a
 * leaver's steps must read them, and `Task.audience` keeps those steps from
 * every other reader. The first key listed is the one an owner's export reads under.
 */
export const MODULE_ROW_READ_KEYS: Readonly<Record<GrantedModuleId, readonly string[]>> = {
    CRM: ['crm.view'],
    ERP: [
        'erp_accounting.view',
        'erp_inventory.view',
        'erp_accounting.records_manage',
        'erp_inventory.warehouse',
        'erp_inventory.purchasing',
        'erp_hr.manage',
    ],
    // Islestone, the PM module, runs its own work engine (owner decision 799) and
    // never writes a task row (the CHECK on `Task.sourceModule`), so no task
    // row is ever the module's to read.
    PM: [],
};

/** Whether a permission set holds `<domain>.<key>`: only an exact `true` counts. */
function holdsDottedKey(permissions: Readonly<Record<string, unknown>> | null | undefined, dotted: string): boolean {
    const [domainName, key] = dotted.split('.');
    const domain = permissions?.[domainName];
    if (domain === null || typeof domain !== 'object') return false;
    return (domain as Record<string, unknown>)[key] === true;
}

/**
 * The modules whose rows a request may read (Inflect Business P05.1a): the
 * modules it holds, less any none of whose read keys (`MODULE_ROW_READ_KEYS`)
 * the person holds. An auditor without `crm.view` in a workspace holding CRM
 * sees no CRM task through any list, route or tool, because this, not the held
 * list, is what `runInTenantContext` binds as `app.held_modules`. A key is
 * held only when it reads exactly `true`: a missing domain, a missing key and
 * no permission set at all read as not held (fail closed).
 */
export function modulesReadableBy(
    held: readonly string[] | null | undefined,
    permissions: Readonly<Record<string, unknown>> | null | undefined,
): GrantedModuleId[] {
    const list = held ?? [];
    return GRANTED_MODULES.filter((id) => {
        if (!list.includes(id)) return false;
        const keys = MODULE_ROW_READ_KEYS[id];
        return keys.length === 0 || keys.some((key) => holdsDottedKey(permissions, key));
    });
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
    /** The workspace holds the module read-only now: its commercial term lapsed or is suspended (P12.1b). */
    | 'MODULE_READ_ONLY'
    /** The work was written under newer module rules than this worker enforces (P02.3b). */
    | 'NEWER_POLICY'
    /** The module's dispatch is held in the workspace after a database restore (P13.2a). */
    | 'DISPATCH_HELD';

/** The refusal code every server gate uses for a module the workspace does not hold. */
export const MODULE_NOT_GRANTED = 'MODULE_NOT_GRANTED' as const;

/** What a path is, to the module gate. */
export type ModulePath =
    /** Under a granted module's root in the workspace tree. */
    | {
          readonly kind: 'module';
          readonly module: GrantedModuleId;
          readonly tenantSlug: string;
          readonly api: boolean;
          /** A section of the admin console (`admin/<root>…`, U24), not one of the module's own pages. */
          readonly adminSection: boolean;
      }
    /**
     * A page (P01.4) or API (P11.3b) under a granted module's root in the
     * organization console: admitted only when the caller says the
     * organization holds the module.
     */
    | { readonly kind: 'org-module'; readonly module: GrantedModuleId; readonly orgSlug: string; readonly api: boolean }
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
 * The module whose admin console section a segment under `admin` names: its
 * root, or its root and a hyphen (`crm`, `crm-pipelines`), in any case. The
 * same names `module-admin-console` holds a module's settings to.
 */
export function moduleOfAdminSection(segment: string | undefined): GrantedModuleId | null {
    if (segment === undefined) return null;
    const key = segment.toLowerCase();
    for (const [root, id] of Object.entries(GRANTED_MODULE_ROOTS)) {
        if (key === root || key.startsWith(`${root}-`)) return id;
    }
    return null;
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
        if (owner) return { kind: 'module', module: owner, tenantSlug: tenant[1], api, adminSection: false };
        const section = segments[0]?.toLowerCase() === 'admin' ? moduleOfAdminSection(segments[1]) : null;
        return section
            ? { kind: 'module', module: section, tenantSlug: tenant[1], api, adminSection: true }
            : { kind: 'outside' };
    }
    const org = pathname.match(/^(?:\/api)?\/org\/([^/]+)(\/.*)?$/);
    if (org) {
        const segments = readSegments(org[2] ?? '');
        if (segments === null) return { kind: 'unreadable', api };
        const owner = moduleOfSegment(segments[0]);
        if (!owner) return { kind: 'outside' };
        return { kind: 'org-module', module: owner, orgSlug: org[1], api };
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

/**
 * The granted module whose own pages (or API) a workspace path is under, or
 * `null`. The shell's question: inside a module its rail replaces the
 * product's sections. A module's admin console section is not one of its
 * pages (the console's navigation stays), so it answers `null` here; ask
 * `moduleOwningPathname` for whether a path needs the grant.
 */
export function moduleOfPathname(pathname: string | null | undefined): GrantedModuleId | null {
    if (!pathname) return null;
    const path = classifyModulePath(pathname.split(/[?#]/)[0]);
    return path.kind === 'module' && !path.adminSection ? path.module : null;
}

/**
 * The granted module a workspace path needs, its pages and its admin console
 * section alike, or `null`. For what is shown only while the workspace holds
 * the module (recent items, remembered locations).
 */
export function moduleOwningPathname(pathname: string | null | undefined): GrantedModuleId | null {
    if (!pathname) return null;
    const path = classifyModulePath(pathname.split(/[?#]/)[0]);
    return path.kind === 'module' ? path.module : null;
}

/** The granted module an organization console page is under, or `null`. */
export function orgModuleOfPathname(pathname: string | null | undefined): GrantedModuleId | null {
    if (!pathname) return null;
    const path = classifyModulePath(pathname.split(/[?#]/)[0]);
    return path.kind === 'org-module' && !path.api ? path.module : null;
}

/** The tenant context's answer for the granted modules. `true` only counts. */
export type HeldModuleFlags = { readonly [root in GrantedModuleRoot]?: boolean };

/** The flags for the modules held, one per root (`true` only for a module in `held`). */
export function heldModuleFlagsOf(held: readonly string[]): HeldModuleFlags {
    return Object.fromEntries(
        (Object.entries(GRANTED_MODULE_ROOTS) as Array<[GrantedModuleRoot, GrantedModuleId]>).map(([root, id]) => [root, held.includes(id)]),
    ) as HeldModuleFlags;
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

/**
 * The held modules as one stable string (their roots, comma-joined, in registry
 * order): what a client hook memoises on, so a hook never names the roots and
 * a module added to the registry is read without touching it.
 */
export function heldModulesKey(flags: HeldModuleFlags | null | undefined): string {
    if (!flags) return '';
    return (Object.keys(GRANTED_MODULE_ROOTS) as GrantedModuleRoot[]).filter((root) => flags[root] === true).join(',');
}

/** The modules a `heldModulesKey` names, in registry order. */
export function heldGrantedModulesOfKey(key: string): GrantedModuleId[] {
    const roots = new Set(key.split(','));
    return (Object.keys(GRANTED_MODULE_ROOTS) as GrantedModuleRoot[])
        .filter((root) => roots.has(root))
        .map((root) => GRANTED_MODULE_ROOTS[root]);
}
