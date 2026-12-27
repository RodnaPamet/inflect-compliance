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
import { moduleOfPermissionDomain, permissionsForMembership, withHeldModules } from '@/lib/permissions';
import { hasPermission } from '@/lib/security/permission-key';
import { resolveTenantContext } from '@/lib/tenant-context';

import {
    ADMIN_PAGE_REQUIREMENTS,
    admitsAdminPage,
    type AdminPageRequirement,
    type AdminPageRoute,
} from './admin-page-requirements';

export type AdminPageGate =
    | { readonly allowed: true; readonly ctx: RequestContext; readonly tenantSlug: string }
    | { readonly allowed: false; readonly forbidden: ReactElement };

/**
 * The module whose standing keeps this caller out: it may only be read for now,
 * and the page asks a key of it that nobody holds then (`withHeldModules`). Null
 * where the page would not open to them with the module in full use either: their
 * role, their custom role or their role in the module does not give what it asks.
 * It decides what the refusal says, never whether there is one.
 */
async function closedWhileReadOnly(ctx: RequestContext, requirement: AdminPageRequirement): Promise<GrantedModuleId | null> {
    const closed = requirement.keys
        .filter((key) => !hasPermission(ctx.appPermissions, key))
        .map((key) => moduleOfPermissionDomain(key.split('.')[0] ?? ''))
        .find((owner) => owner !== null && ctx.readOnlyModules?.includes(owner));
    if (!closed) return null;
    const { membership } = await resolveTenantContext({ tenantId: ctx.tenantId }, ctx.userId);
    const inFullUse = withHeldModules(permissionsForMembership(membership), ctx.heldModules);
    return admitsAdminPage({ ...ctx, appPermissions: inFullUse }, requirement) ? closed : null;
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
    const closed = await closedWhileReadOnly(ctx, ADMIN_PAGE_REQUIREMENTS[route]);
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
