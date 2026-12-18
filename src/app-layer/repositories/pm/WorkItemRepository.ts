/**
 * The PM module's work items (Islestone module A2; Islestone's
 * `WorkItemRepository.ts`, same licensor). A2a holds the lock a workflow
 * state's delete takes; A2b brings the reads and writes.
 *
 * Every method carries `tenantId` in its own `where`. Every write that changes
 * more than one item takes a `LockedWorkItemIds`, which only the lock methods
 * here mint, in id order (Islestone's decision 173).
 */
import type { PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { recordNotice } from '@/lib/pm/live/collector';
import { mintLockedWorkItemIds, type LockedWorkItemIds } from './work-item-locks';
import { itemNotices } from './work-item-notices';

export class WorkItemRepository {
    /** Lock every row in a workflow state, deleted rows included (a state's delete moves them all). */
    static async lockInState(db: PrismaTx, ctx: RequestContext, stateId: string): Promise<LockedWorkItemIds> {
        const rows = await db.$queryRaw<Array<{ id: string }>>`
            SELECT "id" FROM pm."WorkItem"
             WHERE "tenantId" = ${ctx.tenantId} AND "stateId" = ${stateId}
             ORDER BY "id"
               FOR UPDATE`;
        return mintLockedWorkItemIds(rows.map((r) => r.id));
    }

    /** Lock the given items in id order, deleted ones included; the ids answered are the rows that exist. */
    static async lockForWrite(db: PrismaTx, ctx: RequestContext, ids: readonly string[]): Promise<LockedWorkItemIds> {
        if (ids.length === 0) return mintLockedWorkItemIds([]);
        const rows = await db.$queryRaw<Array<{ id: string }>>`
            SELECT "id" FROM pm."WorkItem"
             WHERE "tenantId" = ${ctx.tenantId} AND "id" = ANY(${[...new Set(ids)]}::text[])
             ORDER BY "id"
               FOR UPDATE`;
        return mintLockedWorkItemIds(rows.map((r) => r.id));
    }

    /** Increase the version of locked items (a label taken off them changes what they show). */
    static async bumpVersion(db: PrismaTx, ctx: RequestContext, locked: LockedWorkItemIds): Promise<number> {
        if (locked.length === 0) return 0;
        const result = await db.workItem.updateMany({
            where: { tenantId: ctx.tenantId, id: { in: [...locked] } },
            data: { version: { increment: 1 } },
        });
        if (result.count > 0) recordNotice(db, ctx.tenantId, ...itemNotices('upsert', locked));
        return result.count;
    }
}
