/**
 * #6045 — the surfaces outside the admin console that send people to
 * Admin → External auditors (the retired list's old address, the Audits hub's
 * link) ask `mayOpenExternalAuditorsPane`. It must say exactly what the pane's
 * own gate says, its `ADMIN_PAGE_REQUIREMENTS` row, or a link would open on a
 * forbidden page, or a person the pane admits would never be offered it.
 */
import type { Role } from '@prisma/client';

import {
    ADMIN_PAGE_REQUIREMENTS,
    admitsAdminPage,
} from '@/app/t/[tenantSlug]/(app)/admin/_lib/admin-page-requirements';
import { mayOpenExternalAuditorsPane } from '@/lib/external-audit/pane-access';
import { getPermissionsForRole } from '@/lib/permissions';

const ROLES: Role[] = ['OWNER', 'ADMIN', 'EDITOR', 'READER', 'AUDITOR', 'AI_ADMIN', 'EXTERNAL_AUDITOR'];
const requirement = ADMIN_PAGE_REQUIREMENTS['/admin/external-auditors'];

const gate = (membershipRole: Role, base: Role) => {
    const viewer = {
        membershipRole,
        appPermissions: getPermissionsForRole(base),
        permissions: { canRead: true, canWrite: false, canAdmin: false, canAudit: false, canExport: false },
    };
    return {
        pane: admitsAdminPage(viewer, requirement),
        helper: mayOpenExternalAuditorsPane(viewer),
    };
};

describe.each(ROLES)('a %s membership', (membershipRole) => {
    it.each(ROLES)('with %s permissions: the helper agrees with the pane gate', (base) => {
        const { pane, helper } = gate(membershipRole, base);
        expect(helper).toBe(pane);
    });
});

it('admits an Owner and an Admin, and nobody else, on their own role', () => {
    expect(ROLES.filter((r) => mayOpenExternalAuditorsPane({ membershipRole: r, appPermissions: getPermissionsForRole(r) }))).toEqual([
        'OWNER',
        'ADMIN',
    ]);
});

it('refuses a membership whose role is unknown', () => {
    expect(mayOpenExternalAuditorsPane({ membershipRole: null, appPermissions: getPermissionsForRole('OWNER') })).toBe(false);
});
