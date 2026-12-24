/**
 * The role SCIM writes in a workspace of a given product edition.
 */
import { tenantEditionAdmitsRole } from '@/lib/edition/tenant-edition';
import { logger } from '@/lib/observability/logger';
import type { ScimAssignableRole } from './roles';

/**
 * The role SCIM writes in this workspace (Infleqt Audit 1c). An audit firm's
 * workspace holds Partner, Manager and Auditor only, and SCIM writes none of
 * the first two, so a Reader or Editor it resolved (its default is Reader) is
 * written as Auditor, the firm's staff role, and logged. Refusing instead
 * would fail every default push from a firm's identity provider.
 */
export async function scimRoleForEdition(tenantId: string, role: ScimAssignableRole): Promise<ScimAssignableRole> {
    if (await tenantEditionAdmitsRole({ tenantId }, role)) return role;
    logger.warn('SCIM role outside the edition, written as AUDITOR', {
        component: 'scim', tenantId, requestedRole: role,
    });
    return 'AUDITOR';
}
