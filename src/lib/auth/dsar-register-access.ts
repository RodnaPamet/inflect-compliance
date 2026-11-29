/**
 * #6033 — who may open the DSAR register, as a shared predicate.
 *
 * Owner decision 2026-11-29: the Auditor's `admin.compliance_dsar_view` is made
 * to work, so an auditor reads the register as compliance evidence. The page's
 * row in `admin/_lib/admin-page-requirements.ts` reads `DSAR_REGISTER_PAGE_ROLES`
 * from here, and the Audits hub reads `mayOpenDsarRegister` to decide whether
 * to link the register. A route directory is not a module other surfaces import
 * from (`tests/guards/route-import-boundaries.test.ts`), so the rule lives here
 * and both read it. `tests/unit/admin-page-requirements.test.ts` holds this
 * predicate equal to the page gate for every built-in role, key held or not.
 *
 * Pure and client-safe: no server import, a type-only import of the role enum.
 */
import type { Role } from '@prisma/client';

import type { PermissionSet } from '@/lib/permissions';

/** The membership roles the register admits: the edge's admin roles and AUDITOR. */
export const DSAR_REGISTER_PAGE_ROLES = ['OWNER', 'ADMIN', 'AUDITOR'] as const satisfies readonly Role[];

/**
 * Whether a member opens the DSAR register: their OWN membership role (never a
 * custom role's base, as the edge reads it) is one of `DSAR_REGISTER_PAGE_ROLES`,
 * and their permission set holds `admin.compliance_dsar_view`. An absent role
 * or permission set admits nobody.
 */
export function mayOpenDsarRegister(viewer: {
    readonly membershipRole?: Role | string | null;
    readonly appPermissions?: Pick<PermissionSet, 'admin'> | null;
}): boolean {
    const role = viewer.membershipRole;
    if (role == null || !(DSAR_REGISTER_PAGE_ROLES as readonly string[]).includes(role)) return false;
    return viewer.appPermissions?.admin?.compliance_dsar_view === true;
}
