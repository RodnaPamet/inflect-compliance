/**
 * Which granted modules a workspace holds, and the gate's server half
 * (Inflect Business P01.1).
 *
 * ═══ ONE READER ═══
 *
 * Every surface that asks "does this workspace hold CRM or ERP?" asks
 * `tenantHoldsModule`: the edge middleware, `getTenantCtx`, `getLegacyCtx`,
 * `tryApiKeyAuth`, the `(app)` layout, each module's own layout and the module
 * switcher. An organization holds a module when one of its workspaces does
 * (`src/lib/server/org-modules.server.ts`, which asks this reader for each).
 * `tests/unit/module-gate.test.ts` refuses a read of the two variables
 * anywhere else in `src/`.
 *
 * ═══ THE GRANT SOURCE, UNTIL P02 ═══
 *
 * P02 builds policy modes and audited grant rows. Until then a workspace holds
 * a module only when the operator names its slug in
 * `MODULE_PREVIEW_CRM_TENANTS` / `MODULE_PREVIEW_ERP_TENANTS` (U19, decided:
 * pre-release work runs behind flags in production, on internal workspaces
 * only). Unset names nobody, so every merge reaches production with both
 * modules closed to every workspace. The edge can read this without a
 * database, which is why the claim carries nothing for it.
 *
 * Holding a module never widens the edition: an audit-edition workspace is
 * still refused a CRM or ERP path by the edition gate behind this one.
 */
import type { NextRequest } from 'next/server';
import { env } from '@/env';
import { notFound } from '@/lib/errors/types';
import {
    GRANTED_MODULES,
    MODULE_NOT_GRANTED,
    moduleGateRefusal,
    moduleTenantAllowlist,
    type GrantedModuleId,
} from './gate';

function allowlistOf(module: GrantedModuleId): string | undefined {
    switch (module) {
        case 'CRM':
            return env.MODULE_PREVIEW_CRM_TENANTS;
        case 'ERP':
            return env.MODULE_PREVIEW_ERP_TENANTS;
    }
}

/** Whether the workspace named by `tenantSlug` holds `module`. No slug holds nothing. */
export function tenantHoldsModule(module: GrantedModuleId, tenantSlug: string | null | undefined): boolean {
    if (typeof tenantSlug !== 'string' || tenantSlug.trim() === '') return false;
    return moduleTenantAllowlist(allowlistOf(module)).has(tenantSlug.trim().toLowerCase());
}

/** The granted modules a workspace holds, in registry order. */
export function tenantGrantedModules(tenantSlug: string | null | undefined): GrantedModuleId[] {
    return GRANTED_MODULES.filter((m) => tenantHoldsModule(m, tenantSlug));
}

/**
 * Whether the grant source names any workspace for `module`. The edge's answer
 * for an organization's module page (P01.4): it cannot tell which workspaces an
 * organization has without the database, so a module nobody holds is refused
 * there, and otherwise the page's own layout decides (`orgHoldsModule`).
 */
export function moduleNamesAnyWorkspace(module: GrantedModuleId): boolean {
    return moduleTenantAllowlist(allowlistOf(module)).size > 0;
}

/**
 * The edge's and the layout's question for one path: `null` when the module
 * gate admits it or has nothing to say, otherwise the refusal.
 */
export function moduleRefusalFor(pathname: string) {
    return moduleGateRefusal(pathname, tenantHoldsModule, (module) => moduleNamesAnyWorkspace(module));
}

/**
 * The API gate: refuse a request under a module root the workspace does not
 * hold, as a 404 (`MODULE_NOT_GRANTED`). Called by the context builders for a
 * session and for an API key alike, BEFORE the edition gate. `tenantSlug` is
 * the workspace the context resolved, which must also be the one the path
 * names: a key or a session for one workspace never reaches another's module.
 * A call with no request is a server component's, whose page the layouts have
 * already judged.
 */
export function assertModuleAdmitsRequest(tenantSlug: string, req: NextRequest | undefined): void {
    if (!req) return;
    const pathname = new URL(req.url).pathname;
    const refusal = moduleGateRefusal(
        pathname,
        (module, pathSlug) => pathSlug.toLowerCase() === tenantSlug.toLowerCase() && tenantHoldsModule(module, tenantSlug),
    );
    if (refusal) throw notFound('Not Found', { reason: MODULE_NOT_GRANTED });
}

/**
 * The data gate: every read or write of a module's data asks this first, so a
 * module's data is never loaded for a workspace that does not hold it,
 * whatever path, page or job reached the usecase. A context with no workspace
 * slug holds nothing. Refuses as the API gate does: a 404,
 * `MODULE_NOT_GRANTED`.
 */
export function assertTenantHoldsModule(ctx: { readonly tenantSlug?: string }, module: GrantedModuleId): void {
    if (!tenantHoldsModule(module, ctx.tenantSlug)) throw notFound('Not Found', { reason: MODULE_NOT_GRANTED });
}
