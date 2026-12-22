/**
 * The audit row of a SCIM operation. SCIM has no user session, so the row's
 * actor type is `SCIM` and it names no actor.
 */
import { appendAuditEntry } from '@/lib/audit/audit-writer';
import { logger } from '@/lib/observability/logger';

/**
 * Emit a structured SCIM audit event to the immutable audit log.
 *
 * `entityId` is the person's user id on a `TenantMembership` row, and the
 * invitation's id on a `TenantInvite` row, for a person who has not joined.
 * It is the only thing that names them: `details` carries no e-mail address,
 * SCIM `userName` or name (#5950, owner decision 2026-11-25), because the row
 * is streamed to the tenant's SIEM and outlives an erasure.
 */
export async function emitScimAudit(
    tenantId: string,
    action: string,
    entityId: string,
    details: Record<string, unknown>,
    entity: 'TenantMembership' | 'TenantInvite' = 'TenantMembership',
): Promise<void> {
    try {
        await appendAuditEntry({
            tenantId,
            userId: null,
            actorType: 'SCIM',
            entity,
            entityId,
            action,
            detailsJson: {
                category: 'scim_provisioning',
                schemaVersion: 1,
                ...details,
                // A deprovision names the person by id under the key every
                // removal shares (#5940), as `MEMBER_REMOVED` does. `entityId`
                // is already the user id here; the shared key is what a DSAR
                // erasure's TARGET_RECORD read looks for.
                ...(action === 'SCIM_USER_DEACTIVATED' ? { targetUserId: entityId } : {}),
            },
        });
    } catch (err) {
        // Audit failures must never block SCIM provisioning
        logger.error('SCIM audit event failed', {
            component: 'scim', action, entityId,
            error: err instanceof Error ? err : new Error(String(err)),
        });
    }
}
