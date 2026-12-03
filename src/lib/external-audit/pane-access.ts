/**
 * Who may open Admin → External auditors (#6045, auditor step 16), for the
 * surfaces outside the admin console that send people there: the retired
 * auditor list's old address and the Audits hub's link.
 *
 * The pane's own gate is its `ADMIN_PAGE_REQUIREMENTS` row (`admin.view` +
 * `admin.members`, on a membership the edge admits to the admin console).
 * That module sits in the admin route's private `_lib`, which no other route
 * may import, so this is the same rule over the same helpers, and
 * `tests/unit/external-auditors-pane-access.test.ts` holds it equal to the
 * row for every built-in role.
 *
 * Client-safe: no server imports.
 */
import type { PermissionSet } from '@/lib/permissions';
import { membershipOpensAdminConsole } from '@/lib/auth/edge-admin-roles';
import { hasPermission } from '@/lib/security/permission-key';

export function mayOpenExternalAuditorsPane(viewer: {
    membershipRole?: string | null;
    appPermissions?: PermissionSet | null;
}): boolean {
    const granted = viewer.appPermissions;
    return (
        membershipOpensAdminConsole(viewer.membershipRole) &&
        granted != null &&
        hasPermission(granted, 'admin.view') &&
        hasPermission(granted, 'admin.members')
    );
}
