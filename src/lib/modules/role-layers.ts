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
import {
    PM_ASSIGNABLE_MODULE_ROLES,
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
    /** The permission domains the layer decides, with their actions. */
    readonly schema: Readonly<Record<string, readonly string[]>>;
    /** The layer's domains as a role holds them; `null` is no module role (every key false). */
    permissionsForRole(role: string | null): Record<string, Record<string, boolean>>;
    /** The role a membership resolves to from its row's role (`null`: no row). */
    resolve(stored: string | null, inflectRole: Role): string | null;
    /** What a job's system context holds in the module. */
    readonly systemRole: string;
}

export const PM_ROLE_LAYER: ModuleRoleLayer = {
    module: 'PM',
    roles: PM_MODULE_ROLES,
    assignableRoles: PM_ASSIGNABLE_MODULE_ROLES,
    schema: PM_PERMISSION_SCHEMA,
    permissionsForRole: (role) =>
        pmPermissionsForRole(role === null || !(PM_MODULE_ROLES as readonly string[]).includes(role) ? null : (role as PmModuleRole)) as unknown as Record<string, Record<string, boolean>>,
    resolve: resolvePmRole,
    systemRole: PM_SYSTEM_MODULE_ROLE,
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
