/**
 * The PM module's writes to work items that name a member, run only inside a
 * member's removal (Islestone module A1; Islestone's `lockItemsOfPerson`,
 * `unassignAll` and `clearPersonValuesInTx`, same licensor; person values
 * since A5a).
 *
 * Every query names `tenantId` and the `pm` schema (owner decision 808).
 * Items are locked in id order in one statement before anything writes them
 * (Islestone's decision 173), so the removal and a multi-item write on the
 * same items take their locks in the same order. Each write that raises an
 * item's version records its change notice, as every other writer does.
 */
import type { PrismaTx } from '@/lib/db-context';
import { recordNotice } from '@/lib/pm/live/collector';

import { itemNotices } from './work-item-notices';

export class WorkItemMemberRepository {
    /**
     * Lock every item that names `userId` (its assignee, the person it waits
     * on, or a person value of one of its fields) and `alsoIds` (the items
     * whose review still asks them, read through `ReviewRepository`, the
     * reviewer table's one seam; A13a), deleted ones included, in id order, in
     * one statement, so the removal takes its item locks in a single order.
     */
    static async lockItemsNamingMember(db: PrismaTx, tenantId: string, userId: string, alsoIds: readonly string[] = []): Promise<string[]> {
        const rows = await db.$queryRaw<Array<{ id: string }>>`
            SELECT w."id" FROM pm."WorkItem" w
             WHERE w."tenantId" = ${tenantId}
               AND w."id" IN (
                   SELECT a."id" FROM pm."WorkItem" a WHERE a."tenantId" = ${tenantId} AND a."assigneeId" = ${userId}
                   UNION
                   SELECT b."id" FROM pm."WorkItem" b WHERE b."tenantId" = ${tenantId} AND b."waitingOnUserId" = ${userId}
                   UNION
                   SELECT v."workItemId" FROM pm."CustomFieldValue" v WHERE v."tenantId" = ${tenantId} AND v."userId" = ${userId}
                   UNION
                   SELECT unnest(${[...new Set(alsoIds)]}::text[]))
             ORDER BY w."id"
               FOR UPDATE OF w`;
        return rows.map((r) => r.id);
    }

    /**
     * Unassign every item assigned to `userId`, each version increased. The
     * predicate, not the locked ids, decides the rows: after the membership
     * is locked no writer can name the person again, so the second pass finds
     * exactly what a writer committed between the two.
     */
    static async unassignAll(db: PrismaTx, tenantId: string, userId: string): Promise<number> {
        const written = await db.$queryRaw<Array<{ id: string }>>`
            UPDATE pm."WorkItem"
               SET "assigneeId" = NULL, "version" = "version" + 1, "updatedAt" = now()
             WHERE "tenantId" = ${tenantId} AND "assigneeId" = ${userId}
         RETURNING "id"`;
        recordNotice(db, tenantId, ...itemNotices('upsert', written.map((r) => r.id)));
        return written.length;
    }

    /**
     * Clear `userId` from every item that waits on them (A10a), each version
     * increased. The predicate decides the rows, as `unassignAll`'s does.
     */
    static async clearWaitingOnAll(db: PrismaTx, tenantId: string, userId: string): Promise<number> {
        const written = await db.$queryRaw<Array<{ id: string }>>`
            UPDATE pm."WorkItem"
               SET "waitingOnUserId" = NULL, "version" = "version" + 1, "updatedAt" = now()
             WHERE "tenantId" = ${tenantId} AND "waitingOnUserId" = ${userId}
         RETURNING "id"`;
        recordNotice(db, tenantId, ...itemNotices('upsert', written.map((r) => r.id)));
        return written.length;
    }

    /**
     * Clear `userId` from every item template that names them as its
     * assignee (A7c; Islestone's `WorkItemTemplateRepository.clearAssignee`).
     * The column has no key, so nothing would refuse the removal: this keeps
     * a template from naming a person who is gone. Answers how many changed.
     */
    static async clearTemplateAssignee(db: PrismaTx, tenantId: string, userId: string): Promise<number> {
        return db.$executeRaw`
            UPDATE pm."WorkItemTemplate"
               SET "assigneeId" = NULL, "updatedAt" = now()
             WHERE "tenantId" = ${tenantId} AND "assigneeId" = ${userId}`;
    }

    /**
     * Clear every person value naming `userId` (its key is NO ACTION, so the
     * membership's delete would be refused), each item's version increased
     * once. Answers how many items changed. The predicate decides the rows, as
     * `unassignAll`'s does.
     */
    static async clearPersonValues(db: PrismaTx, tenantId: string, userId: string): Promise<number> {
        const written = await db.$queryRaw<Array<{ id: string }>>`
            WITH cleared AS (
                DELETE FROM pm."CustomFieldValue"
                 WHERE "tenantId" = ${tenantId} AND "userId" = ${userId}
             RETURNING "workItemId")
            UPDATE pm."WorkItem"
               SET "version" = "version" + 1, "updatedAt" = now()
             WHERE "tenantId" = ${tenantId} AND "id" IN (SELECT "workItemId" FROM cleared)
         RETURNING "id"`;
        recordNotice(db, tenantId, ...itemNotices('upsert', written.map((r) => r.id)));
        return written.length;
    }
}
