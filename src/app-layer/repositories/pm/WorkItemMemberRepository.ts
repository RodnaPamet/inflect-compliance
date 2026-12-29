/**
 * The PM module's writes that take people's names off work items: a member's
 * removal (Islestone module A1; Islestone's `lockItemsOfPerson`, `unassignAll`
 * and `clearPersonValuesInTx`, same licensor; person values since A5a), and, since
 * 8.4d, people who no longer see a project, off the items `among` names alone,
 * which that caller has locked (`usecases/pm/project-outsiders.ts`).
 *
 * Every query names `tenantId` and the `pm` schema (owner decision 808).
 * Items are locked in id order in one statement before anything writes them
 * (Islestone's decision 173), so the removal and a multi-item write on the
 * same items take their locks in the same order. Each write that raises an
 * item's version records its change notice, as every other writer does.
 */
import { Prisma } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';
import { recordNotice } from '@/lib/pm/live/collector';

import type { LockedWorkItemIds } from './work-item-locks';
import { itemNotices } from './work-item-notices';

/** One person, or several. */
type Who = string | readonly string[];
const idsOf = (who: Who): string[] => (typeof who === 'string' ? [who] : [...who]);
/** The items a write keeps to, when it is given any. */
const within = (column: Prisma.Sql, among?: LockedWorkItemIds): Prisma.Sql => (among === undefined ? Prisma.empty : Prisma.sql`AND ${column} = ANY(${[...among]}::text[])`);

/** The ids of the items that name a person, and `alsoIds`. */
const idsNaming = (tenantId: string, userId: string, alsoIds: readonly string[]): Prisma.Sql => Prisma.sql`
                   SELECT a."id" FROM pm."WorkItem" a WHERE a."tenantId" = ${tenantId} AND a."assigneeId" = ${userId}
                   UNION
                   SELECT b."id" FROM pm."WorkItem" b WHERE b."tenantId" = ${tenantId} AND b."waitingOnUserId" = ${userId}
                   UNION
                   SELECT v."workItemId" FROM pm."CustomFieldValue" v WHERE v."tenantId" = ${tenantId} AND v."userId" = ${userId}
                   UNION
                   SELECT unnest(${[...new Set(alsoIds)]}::text[])`;

export class WorkItemMemberRepository {
    /**
     * Lock every item that names `userId` (its assignee, the person it waits
     * on, or a person value of one of its fields) and `alsoIds` (the items
     * whose review still asks them, read through `ReviewRepository`, the
     * reviewer table's one seam, A13a; and those they handed to an agent),
     * deleted ones included, in id order, in one statement, so the removal
     * takes its item locks in a single order.
     */
    static async lockItemsNamingMember(db: PrismaTx, tenantId: string, userId: string, alsoIds: readonly string[] = []): Promise<string[]> {
        const rows = await db.$queryRaw<Array<{ id: string }>>`
            SELECT w."id" FROM pm."WorkItem" w
             WHERE w."tenantId" = ${tenantId} AND w."id" IN (${idsNaming(tenantId, userId, alsoIds)})
             ORDER BY w."id"
               FOR UPDATE OF w`;
        return rows.map((r) => r.id);
    }

    /** The same items, read without a lock: once the membership is held, is one among them that is not? */
    static async itemsNamingMember(db: PrismaTx, tenantId: string, userId: string, alsoIds: readonly string[] = []): Promise<string[]> {
        const rows = await db.$queryRaw<Array<{ id: string }>>`
            SELECT w."id" FROM pm."WorkItem" w
             WHERE w."tenantId" = ${tenantId} AND w."id" IN (${idsNaming(tenantId, userId, alsoIds)})`;
        return rows.map((r) => r.id);
    }

    /**
     * What else names `userId` and is held by whoever changes it when they ask for the
     * person's membership: the status reports they write, the item templates that give
     * them an item, the goals and initiatives they lead; in the order the clean-up of a
     * private project takes them too, each kind in id order. `lock` holds them, as the
     * update that clears them does: whoever only links something to a goal or an initiative
     * reads it `FOR KEY SHARE`, maybe with the membership in hand, and does not wait.
     */
    static async recordsNamingMember(db: PrismaTx, tenantId: string, userId: string, lock: boolean): Promise<string[]> {
        const hold = lock ? Prisma.sql`FOR NO KEY UPDATE` : Prisma.empty;
        const ids: string[] = [];
        for (const kind of [
            Prisma.sql`SELECT "id" FROM pm."StatusReportDefinition" WHERE "tenantId" = ${tenantId} AND "ownerUserId" = ${userId} ORDER BY "id" ${hold}`,
            Prisma.sql`SELECT "id" FROM pm."WorkItemTemplate" WHERE "tenantId" = ${tenantId} AND "assigneeId" = ${userId} ORDER BY "id" ${hold}`,
            Prisma.sql`SELECT "id" FROM pm."Goal" WHERE "tenantId" = ${tenantId} AND "leadUserId" = ${userId} ORDER BY "id" ${hold}`,
            Prisma.sql`SELECT "id" FROM pm."Initiative" WHERE "tenantId" = ${tenantId} AND "leadUserId" = ${userId} ORDER BY "id" ${hold}`,
        ]) {
            // guardrail-allow: n+1 — four kinds, one statement each.
            ids.push(...(await db.$queryRaw<Array<{ id: string }>>(kind)).map((r) => r.id));
        }
        return ids;
    }

    /**
     * Unassign every item assigned to `who`, each version increased. The
     * predicate, not the locked ids, decides the rows: once the membership is
     * locked no writer can name the person again, so it finds exactly the
     * items that were locked before.
     */
    static async unassignAll(db: PrismaTx, tenantId: string, who: Who, among?: LockedWorkItemIds): Promise<number> {
        const written = await db.$queryRaw<Array<{ id: string }>>`
            UPDATE pm."WorkItem"
               SET "assigneeId" = NULL, "version" = "version" + 1, "updatedAt" = now()
             WHERE "tenantId" = ${tenantId} AND "assigneeId" = ANY(${idsOf(who)}::text[]) ${within(Prisma.sql`"id"`, among)}
         RETURNING "id"`;
        recordNotice(db, tenantId, ...itemNotices('upsert', written.map((r) => r.id)));
        return written.length;
    }

    /**
     * Clear `who` from every item that waits on them (A10a), each version
     * increased. The predicate decides the rows, as `unassignAll`'s does.
     */
    static async clearWaitingOnAll(db: PrismaTx, tenantId: string, who: Who, among?: LockedWorkItemIds): Promise<number> {
        const written = await db.$queryRaw<Array<{ id: string }>>`
            UPDATE pm."WorkItem"
               SET "waitingOnUserId" = NULL, "version" = "version" + 1, "updatedAt" = now()
             WHERE "tenantId" = ${tenantId} AND "waitingOnUserId" = ANY(${idsOf(who)}::text[]) ${within(Prisma.sql`"id"`, among)}
         RETURNING "id"`;
        recordNotice(db, tenantId, ...itemNotices('upsert', written.map((r) => r.id)));
        return written.length;
    }

    /**
     * Clear `who` from every item template, or every one of a project, that
     * names them as its assignee (A7c; Islestone's `WorkItemTemplateRepository.clearAssignee`).
     * The column has no key, so nothing would refuse the removal: this keeps
     * a template from naming a person who is gone. Answers how many changed.
     */
    static async clearTemplateAssignee(db: PrismaTx, tenantId: string, who: Who, projectId?: string): Promise<number> {
        return db.$executeRaw`
            UPDATE pm."WorkItemTemplate"
               SET "assigneeId" = NULL, "updatedAt" = now()
             WHERE "tenantId" = ${tenantId} AND "assigneeId" = ANY(${idsOf(who)}::text[]) ${projectId === undefined ? Prisma.empty : Prisma.sql`AND "projectId" = ${projectId}`}`;
    }

    /**
     * Clear every person value naming `who` (its key is NO ACTION, so the
     * membership's delete would be refused), each item's version increased
     * once. Answers how many items changed. The predicate decides the rows, as
     * `unassignAll`'s does.
     */
    static async clearPersonValues(db: PrismaTx, tenantId: string, who: Who, among?: LockedWorkItemIds): Promise<number> {
        const written = await db.$queryRaw<Array<{ id: string }>>`
            WITH cleared AS (
                DELETE FROM pm."CustomFieldValue"
                 WHERE "tenantId" = ${tenantId} AND "userId" = ANY(${idsOf(who)}::text[]) ${within(Prisma.sql`"workItemId"`, among)}
             RETURNING "workItemId")
            UPDATE pm."WorkItem"
               SET "version" = "version" + 1, "updatedAt" = now()
             WHERE "tenantId" = ${tenantId} AND "id" IN (SELECT "workItemId" FROM cleared)
         RETURNING "id"`;
        recordNotice(db, tenantId, ...itemNotices('upsert', written.map((r) => r.id)));
        return written.length;
    }
}
