/**
 * The module release flag, the edge's half of the module gate (Inflect
 * Business P01.1, P02.1).
 *
 * ═══ TWO HALVES ═══
 *
 * A workspace holds CRM or ERP only when BOTH halves say so:
 *
 *   1. The RELEASE FLAG, read here: the operator names the workspace's slug in
 *      `MODULE_PREVIEW_CRM_TENANTS` / `MODULE_PREVIEW_ERP_TENANTS` /
 *      `MODULE_PREVIEW_PM_TENANTS` (U19,
 *      decided: pre-release work runs behind flags in production, on internal
 *      workspaces only). Unset names nobody. The edge middleware and the
 *      `(app)` layout read it with no database, so a workspace the flag does
 *      not name is refused before anything is queried.
 *   2. The GRANT, read on the server (`src/lib/server/module-grants.server.ts`):
 *      the workspace's organization holds a live module grant and the
 *      workspace is not switched off for it (U26).
 *
 * `tests/unit/module-gate.test.ts` refuses a read of the two variables
 * anywhere else in `src/`. Holding a module never widens the edition: an
 * audit-edition workspace is still refused a CRM or ERP path by the edition
 * gate behind this one.
 */
import { env } from '@/env';
import { moduleGateRefusal, moduleTenantAllowlist, type GrantedModuleId } from './gate';

function allowlistOf(module: GrantedModuleId): string | undefined {
    switch (module) {
        case 'CRM':
            return env.MODULE_PREVIEW_CRM_TENANTS;
        case 'ERP':
            return env.MODULE_PREVIEW_ERP_TENANTS;
        case 'PM':
            return env.MODULE_PREVIEW_PM_TENANTS;
    }
}

/**
 * Whether the release flag names the workspace `tenantSlug` for `module`. A
 * flag alone holds nothing: the server also asks the grant. No slug is named
 * by nothing.
 */
export function moduleFlagAdmits(module: GrantedModuleId, tenantSlug: string | null | undefined): boolean {
    if (typeof tenantSlug !== 'string' || tenantSlug.trim() === '') return false;
    return moduleTenantAllowlist(allowlistOf(module)).has(tenantSlug.trim().toLowerCase());
}

/**
 * Whether the release flag names any workspace for `module`. The edge's answer
 * for an organization's module page (P01.4): it cannot tell which workspaces an
 * organization has without the database, so a module the flag names for nobody
 * is refused there, and otherwise the page's own layout decides
 * (`orgHoldsModule`).
 */
export function moduleNamesAnyWorkspace(module: GrantedModuleId): boolean {
    return moduleTenantAllowlist(allowlistOf(module)).size > 0;
}

/**
 * The edge's and the `(app)` layout's question for one path, on the flag
 * alone: `null` when the flag admits it or the gate has nothing to say,
 * otherwise the refusal. The grant is asked behind it, on the server.
 */
export function moduleRefusalFor(pathname: string) {
    return moduleGateRefusal(pathname, moduleFlagAdmits, (module) => moduleNamesAnyWorkspace(module));
}
