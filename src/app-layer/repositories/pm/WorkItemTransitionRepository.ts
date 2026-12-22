/**
 * The PM module's reads of the work-item transition record (Islestone
 * module A6b; Islestone's `WorkItemTransitionRepository.ts`, same licensor,
 * its 2.5a burn-up reads). The only module with queries against
 * `WorkItemTransition`, whose one writer is the trigger
 * `pm.work_item_transition_record`; `app_user` reads it and writes none of
 * it. Every query filters by `tenantId` (row-level security and the module
 * policy also scope it).
 */
import type { WorkflowStateCategory } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';

type Ctx = Pick<RequestContext, 'tenantId'>;

/** The most items a burn-up follows (an item ever in the cycle); one past it marks the chart truncated. */
export const BURN_UP_ITEM_CAP = 5_000;
/** The most transitions a burn-up reads (several changes per item). */
export const BURN_UP_TRANSITION_CAP = 100_000;

export interface TransitionRow {
    id: bigint;
    workItemId: string;
    projectId: string;
    cycleId: string | null;
    stateCategory: WorkflowStateCategory;
    deleted: boolean;
    at: Date;
    /** The estimate the row records (A19a); NULL in rows written before. */
    estimatePoints: number | null;
    estimateMinutes: number | null;
}

export class WorkItemTransitionRepository {
    /** The items ever recorded in a cycle, by id, one past the cap. */
    static async itemIdsEverInCycle(db: PrismaTx, ctx: Ctx, cycleId: string): Promise<string[]> {
        const rows = await db.workItemTransition.findMany({
            where: { tenantId: ctx.tenantId, cycleId },
            distinct: ['workItemId'],
            orderBy: { workItemId: 'asc' },
            take: BURN_UP_ITEM_CAP + 1,
            select: { workItemId: true },
        });
        return rows.map((r) => r.workItemId);
    }

    /** Every transition of the items up to `until` (the burn-up's facts). */
    static async transitionsOf(db: PrismaTx, ctx: Ctx, workItemIds: readonly string[], until: Date): Promise<TransitionRow[]> {
        if (workItemIds.length === 0) return [];
        return db.workItemTransition.findMany({
            where: { tenantId: ctx.tenantId, workItemId: { in: [...workItemIds] }, at: { lte: until } },
            orderBy: [{ at: 'asc' }, { id: 'asc' }],
            take: BURN_UP_TRANSITION_CAP,
            select: { id: true, workItemId: true, projectId: true, cycleId: true, stateCategory: true, deleted: true, at: true, estimatePoints: true, estimateMinutes: true },
        });
    }
}
