'use client';

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { RequirePermission } from '@/components/require-permission';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { membershipOpensAdminConsole } from '@/lib/auth/edge-admin-roles';
import { layeredModuleAdminSectionOf } from '@/lib/modules/layered-admin-section';
import { useTenantContext } from '@/lib/tenant-context-provider';

import {
    ADMIN_PAGE_REQUIREMENTS,
    adminPageRouteForPath,
    admitsAdminPage,
} from './_lib/admin-page-requirements';

/**
 * Admin layout guard — what the /t/:tenantSlug/admin/* subtree SHOWS a
 * caller without `admin.view`: a consistent "Access Denied" via ForbiddenPage.
 *
 * It is a CLIENT component, so it is a display rule and not a data boundary.
 * By the time it runs, every server-component page below it has already
 * rendered on the server and its props are in the RSC payload, whatever this
 * guard then decides to show. The edge does not refuse an admin PAGE request
 * either (`src/middleware.ts` lets a denied page through to the App Router).
 *
 * So the boundary is per page, on the server:
 *   1. Every admin server page calls `gateAdminPage` (`./_lib/admin-page-gate`)
 *      before it reads anything — `tests/guardrails/admin-layout-guard.test.ts`.
 *   2. API routes — `requirePermission` (separate concern).
 *   3. This layout — the on-screen fallback.
 *
 * The one exception to `admin.view` is read off the server gate's own table:
 * a page whose row in `ADMIN_PAGE_REQUIREMENTS` admits the caller is shown.
 * Every row includes `admin.view` except three, each an owner decision: the
 * audit log (2026-10-29), the reconciliation queue (2026-11-15, #5695) and the
 * DSAR register (2026-11-29, #6033). On those it shows an AUDITOR the page the
 * server renders for them, and adds nobody anywhere else.
 *
 * Every other page also needs the caller's OWN membership role to be one the
 * edge admits to an admin path (OWNER or ADMIN), whatever a custom role
 * grants: the edge reads that role and refuses the page's API calls from
 * anybody else, so a Reader whose custom role carried `admin.view` used to get
 * pages that could not load or save (owner decision 2026-10-30, #4581 B).
 */
export default function AdminLayout({ children }: { children: React.ReactNode }) {
    const t = useTranslations('admin');
    const tenant = useTenantContext();
    const pathname = usePathname() ?? '';
    const route = adminPageRouteForPath(pathname);

    if (route !== null && admitsAdminPage(tenant, ADMIN_PAGE_REQUIREMENTS[route])) {
        return <>{children}</>;
    }
    // Decision 822: a role-layered module's admin section is its own Admins';
    // its page asks the module's key on the server, as the edge leaves it to.
    if (layeredModuleAdminSectionOf(pathname) !== null) {
        return <>{children}</>;
    }

    const forbidden = <ForbiddenPage title={t('forbidden.title')} message={t('forbidden.message')} />;
    if (!membershipOpensAdminConsole(tenant.membershipRole)) {
        return forbidden;
    }

    return (
        <RequirePermission
            resource="admin"
            action="view"
            fallback={forbidden}
        >
            {children}
        </RequirePermission>
    );
}
