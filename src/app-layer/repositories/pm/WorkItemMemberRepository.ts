/**
 * The PM module's writes to work items that name a member, run only inside a
 * member's removal (Islestone module A1; Islestone's `lockItemsOfPerson` and
 * `unassignAll`, same licensor).
 *
 * Every query names `tenantId` and the `pm` schema (owner decision 808).
 * Items are locked in id order in one statement before anything writes them
 * (Islestone's decision 173), so the removal and a multi-item write on the
 * same items take their locks in the same order.
 */
import type { PrismaTx } from '@/lib/db-context';

export class WorkItemMemberRepository {
    /** Lock every item assigned to `userId`, deleted ones included, in id order. */
    static async lockItemsAssignedTo(db: PrismaTx, tenantId: string, userId: string): Promise<string[]> {
        const rows = await db.$queryRaw<Array<{ id: string }>>`
            SELECT w."id" FROM pm."WorkItem" w
             WHERE w."tenantId" = ${tenantId} AND w."assigneeId" = ${userId}
             ORDER BY w."id"
               FOR UPDATE`;
        return rows.map((r) => r.id);
    }

    /**
     * Unassign every item assigned to `userId`, each version increased. The
     * predicate, not the locked ids, decides the rows: after the membership
     * is locked no writer can name the person again, so the second pass finds
     * exactly what a writer committed between the two.
     */
    static async unassignAll(db: PrismaTx, tenantId: string, userId: string): Promise<number> {
        return db.$executeRaw`
            UPDATE pm."WorkItem"
               SET "assigneeId" = NULL, "version" = "version" + 1, "updatedAt" = now()
             WHERE "tenantId" = ${tenantId} AND "assigneeId" = ${userId}`;
    }
}
