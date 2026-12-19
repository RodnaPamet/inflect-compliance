/**
 * The audit entries a PM work item's Activity shows (Islestone module A2c;
 * Islestone's `ActivityRepository.listForWorkItem`, same licensor): the
 * item's `WORK_ITEM_*` entries, newest first, one keyset page, on
 * `AuditLog(tenantId, entityId, createdAt)` (decision 846). The trail is
 * Platform's; the module reads it and never writes it but through `logEvent`.
 */
import type { Prisma } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';
import { buildKeysetWhere, keysetOrderBy, type CursorPayload, type KeysetOrder } from '@/lib/pm/pagination';
import type { RequestContext } from '@/app-layer/types';

export const ACTIVITY_ORDER: KeysetOrder = { column: 'createdAt', direction: 'desc', kind: 'date' };

export class WorkItemActivityRepository {
    static async listForWorkItem(db: PrismaTx, ctx: RequestContext, workItemId: string, page: { limit: number; cursor?: CursorPayload }) {
        return db.auditLog.findMany({
            where: {
                tenantId: ctx.tenantId,
                entityId: workItemId,
                entity: 'WorkItem',
                action: { startsWith: 'WORK_ITEM_' },
                ...(page.cursor ? (buildKeysetWhere(ACTIVITY_ORDER, page.cursor) as Prisma.AuditLogWhereInput) : {}),
            },
            orderBy: keysetOrderBy(ACTIVITY_ORDER) as Prisma.AuditLogOrderByWithRelationInput[],
            take: page.limit + 1,
            select: { id: true, action: true, userId: true, actorType: true, detailsJson: true, createdAt: true },
        });
    }
}
