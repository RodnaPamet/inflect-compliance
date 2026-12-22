/**
 * The audit entries a goal's and an initiative's health history shows
 * (Islestone module A16; Islestone's `ActivityRepository.healthHistory`, same
 * licensor; its owner decision 207). The trail is Platform's; the module reads
 * it and never writes it but through `logEvent`.
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

export class GoalActivityRepository {
    /**
     * The `GOAL_HEALTH_SET` / `INITIATIVE_HEALTH_SET` entries, newest first,
     * at most `take`, on `AuditLog(tenantId, entityId, createdAt)` (decision
     * 846). The values are in each entry's metadata; there is no written
     * update to read.
     */
    static async healthHistory(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, entity: 'Goal' | 'Initiative', entityId: string, take: number) {
        return db.auditLog.findMany({
            where: { tenantId: ctx.tenantId, entity, entityId, action: entity === 'Goal' ? 'GOAL_HEALTH_SET' : 'INITIATIVE_HEALTH_SET' },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take,
            select: { id: true, userId: true, metadataJson: true, createdAt: true },
        });
    }
}
