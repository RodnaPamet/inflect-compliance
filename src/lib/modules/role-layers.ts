/**
 * The module role layers (owner decision 802; `docs/inflect-business/islestone-module.md`,
 * section 5).
 *
 * A module that declares a layer decides its own permission domains from a
 * role the person holds WITHIN the module (`TenantModuleRole`), not from their
 * inflect role. A module without one (CRM, ERP) keeps taking its keys from the
 * inflect role, as before. Today only PM declares a layer.
 *
 * Client-safe and pure: `src/lib/permissions.ts` reads it, and so may a client
 * component. Each layer is built from its module's CONTRACT (the one door
 * Platform code may import, `eslint-rules/module-boundaries.js`), and the
 * module's manifest names the same object (`ModuleManifest.roleLayer`;
 * `tests/unit/module-role-layer.test.ts` holds the two equal).
 */

import type { Role } from '@prisma/client';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { PM_API_KEY_SCOPE_KEYS, PM_KEY_API_ROOT } from '@/lib/modules/pm/contract/api-keys';
import {
    PM_ASSIGNABLE_MODULE_ROLES,
    PM_GROUP_MODULE_ROLES,
    PM_MODULE_ROLES,
    PM_PERMISSION_SCHEMA,
    PM_SYSTEM_MODULE_ROLE,
    pmPermissionsForRole,
    resolvePmRole,
    type PmModuleRole,
} from '@/lib/modules/pm/contract/roles';

export interface ModuleRoleLayer {
    readonly module: GrantedModuleId;
    /** The module's roles, most senior first; the first is the module's owner. */
    readonly roles: readonly string[];
    /**
     * The roles a person may be given (`setMembershipModuleRole`). A role the
     * layer knows but no writer accepts yet (PM's GUEST until 8.4, decision
     * 820) is left out.
     */
    readonly assignableRoles: readonly string[];
    /** The roles a directory group may give, most senior first; never the module's owner. */
    readonly groupRoles: readonly string[];
    /** The permission domains the layer decides, with their actions. */
    readonly schema: Readonly<Record<string, readonly string[]>>;
    /** The layer's domains as a role holds them; `null` is no module role (every key false). */
    permissionsForRole(role: string | null): Record<string, Record<string, boolean>>;
    /** The role a membership resolves to from its row's role (`null`: no row). */
    resolve(stored: string | null, inflectRole: Role): string | null;
    /** What a job's system context holds in the module. */
    readonly systemRole: string;
    /** What an API key may hold in the module, and where it may use it (Islestone module A37). */
    readonly keyApi: ModuleKeyApi;
}

/**
 * A layered module's reach for an API key. The scopes are the module's own
 * closed list: a wildcard carries none of them (`*` and `<resource>:*` are the
 * Platform's), and one names module keys the key holds only while its creator's
 * role in the module holds them (`src/lib/auth/api-key-modules.ts`).
 */
export interface ModuleKeyApi {
    /** The one path under `/api/t/<slug>/` a key reaches in the module; every other module path refuses it. */
    readonly root: string;
    /** Each scope's module keys: domain → actions. */
    readonly scopes: Readonly<Record<string, Readonly<Record<string, readonly string[] | undefined>>>>;
}

export const PM_ROLE_LAYER: ModuleRoleLayer = {
    module: 'PM',
    roles: PM_MODULE_ROLES,
    assignableRoles: PM_ASSIGNABLE_MODULE_ROLES,
    groupRoles: PM_GROUP_MODULE_ROLES,
    schema: PM_PERMISSION_SCHEMA,
    permissionsForRole: (role) =>
        pmPermissionsForRole(role === null || !(PM_MODULE_ROLES as readonly string[]).includes(role) ? null : (role as PmModuleRole)) as unknown as Record<string, Record<string, boolean>>,
    resolve: resolvePmRole,
    systemRole: PM_SYSTEM_MODULE_ROLE,
    keyApi: { root: PM_KEY_API_ROOT, scopes: PM_API_KEY_SCOPE_KEYS },
};

/** Every module that declares a role layer. */
export const MODULE_ROLE_LAYERS: Readonly<Partial<Record<GrantedModuleId, ModuleRoleLayer>>> = {
    PM: PM_ROLE_LAYER,
};

/** The layers as a list, in `MODULE_ROLE_LAYERS`'s order. */
export function moduleRoleLayers(): ModuleRoleLayer[] {
    return Object.values(MODULE_ROLE_LAYERS).filter((l): l is ModuleRoleLayer => l !== undefined);
}

/** The layer that decides `domain`, if any. */
export function layerOfPermissionDomain(domain: string): ModuleRoleLayer | null {
    return moduleRoleLayers().find((l) => Object.prototype.hasOwnProperty.call(l.schema, domain)) ?? null;
}

/** The layer whose API key scope `scope` is, if any. */
export function layerOfKeyScope(scope: string): ModuleRoleLayer | null {
    return moduleRoleLayers().find((l) => Object.prototype.hasOwnProperty.call(l.keyApi.scopes, scope)) ?? null;
}

/** Every layered module's API key scopes, in the layers' order. */
export function moduleKeyScopes(): string[] {
    return moduleRoleLayers().flatMap((l) => Object.keys(l.keyApi.scopes));
}

/**
 * The module keys a list of scopes names in one layer, `domain.action`. Not
 * what the key HOLDS: its creator's module role narrows it.
 */
export function layerKeysOfScopes(layer: ModuleRoleLayer, scopes: readonly string[]): ReadonlySet<string> {
    const out = new Set<string>();
    for (const scope of scopes) {
        if (!Object.prototype.hasOwnProperty.call(layer.keyApi.scopes, scope)) continue;
        for (const [domain, actions] of Object.entries(layer.keyApi.scopes[scope])) {
            for (const action of actions ?? []) out.add(`${domain}.${action}`);
        }
    }
    return out;
}

/**
 * Each held, layered module's resolved role for one person. A module the
 * workspace does not hold has no entry; a held module the person has no role
 * in maps to `null`.
 */
export type ModuleRoles = Partial<Record<GrantedModuleId, string | null>>;

/** A stored `TenantModuleRole` row, as the resolvers read it. */
export interface ModuleRoleRow {
    readonly module: string;
    readonly role: string;
}
