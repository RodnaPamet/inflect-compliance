/**
 * The server-side gate every admin SERVER page applies before it reads.
 *
 * Usage, as the FIRST statement of the page:
 *
 *     const gate = await gateAdminPage('/admin/personnel', params);
 *     if (!gate.allowed) return gate.forbidden;
 *     const rows = await listEmployees(gate.ctx);
 *
 * The context exists only on the admitted branch, so a page cannot reach its
 * data without checking `allowed` first: `gate.ctx` does not type-check above
 * the `if`. A refused caller gets the same forbidden page the admin layout
 * renders, and the page reads nothing.
 *
 * Why the layout's own check does not do this, and how each page's
 * requirement was chosen: `./admin-page-requirements.ts`.
 */
import type { ReactElement } from 'react';
import { getTranslations } from 'next-intl/server';

import { getTenantCtx } from '@/app-layer/context';
import type { RequestContext } from '@/app-layer/types';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { layerOfPermissionDomain } from '@/lib/modules/role-layers';
import { isModuleReadKey, moduleOfPermissionDomain } from '@/lib/permissions';
import { hasPermission } from '@/lib/security/permission-key';

import {
    ADMIN_PAGE_REQUIREMENTS,
    admitsAdminPage,
    admitsRole,
    type AdminPageRequirement,
    type AdminPageRoute,
} from './admin-page-requirements';

export type AdminPageGate =
    | { readonly allowed: true; readonly ctx: RequestContext; readonly tenantSlug: string }
    | { readonly allowed: false; readonly forbidden: ReactElement };

/**
 * The module whose standing keeps this caller out: it may only be read for now,
 * and the page asks a key of it that does more, which nobody holds then
 * (`withHeldModules`). Null where the caller is refused for a reason of their
 * own, their role or another key. It decides what the refusal says, never
 * whether there is one.
 */
function closedWhileReadOnly(
    ctx: Pick<RequestContext, 'appPermissions' | 'membershipRole' | 'moduleRoles' | 'readOnlyModules'>,
    requirement: AdminPageRequirement,
): GrantedModuleId | null {
    const granted = ctx.appPermissions;
    if (!granted || !admitsRole(ctx, requirement)) return null;
    const missing = requirement.keys.filter((key) => !hasPermission(granted, key));
    const owners = missing.map((key) => {
        const [domain = '', action = ''] = key.split('.');
        const owner = moduleOfPermissionDomain(domain);
        if (owner === null || isModuleReadKey(action) || !ctx.readOnlyModules?.includes(owner)) return null;
        // A layered module's own role gives its keys: one that never gives this key does not when the module is back either.
        const layer = layerOfPermissionDomain(domain);
        return layer && !layer.permissionsForRole(ctx.moduleRoles?.[owner] ?? null)[domain]?.[action] ? null : owner;
    });
    return owners.every((owner) => owner !== null) ? (owners[0] ?? null) : null;
}

export async function gateAdminPage(
    route: AdminPageRoute,
    params: Promise<{ tenantSlug: string }>,
): Promise<AdminPageGate> {
    const { tenantSlug } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    if (admitsAdminPage(ctx, ADMIN_PAGE_REQUIREMENTS[route])) {
        return { allowed: true, ctx, tenantSlug };
    }
    // "You do not have permission" would send the module's own Owner looking for who took it away.
    const closed = closedWhileReadOnly(ctx, ADMIN_PAGE_REQUIREMENTS[route]);
    if (closed) {
        const tModules = await getTranslations('modules');
        return {
            allowed: false,
            forbidden: <ForbiddenPage title={tModules('guard.closedTitle')} message={tModules('guard.closed', { module: tModules(`names.${closed}`) })} />,
        };
    }
    const t = await getTranslations('admin');
    return {
        allowed: false,
        forbidden: <ForbiddenPage title={t('forbidden.title')} message={t('forbidden.message')} />,
    };
}
