/**
 * Relations between the PM module's work items (Islestone module A2b;
 * Islestone's `WorkItemRelationRepository`, its 2.1 rules, same licensor).
 *
 * The cycle query walks every BLOCKS edge, edges to soft-deleted items
 * included, with a recursive `UNION` (not `UNION ALL`), so it ends on any
 * graph and a restore can never close a cycle. It is the SQL twin of
 * `wouldCreateCycle` (`src/app-layer/domain/pm/work-item-graph.ts`); the
 * caller holds the workspace's graph lock (`lockWorkItemGraph`) around it and
 * the insert.
 */
import { Prisma, type WorkItemRelationType } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';
import { recordNotice } from '@/lib/pm/live/collector';
import type { RequestContext } from '@/app-layer/types';
import { projectVisibilityWhere, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';

import { itemPartNotices } from './work-item-notices';

/** Relations listed per item and direction. */
export const RELATION_LIST_TAKE = 100;

const END_SELECT = {
    id: true,
    number: true,
    title: true,
    stateCategory: true,
    deletedAt: true,
    projectId: true,
    project: { select: { keyPrefix: true, deletedAt: true } },
} as const;

/** An open item of a project that an open item blocks (7.4a). */
export interface BlockedItemRow {
    id: string;
    number: number;
    title: string;
    keyPrefix: string;
    dueDate: Date | null;
    /** How many such items the project has, those past the read's limit included. */
    total: number;
}

/** An open item that blocks another, with how many do: all of them, and those the reader does not see, whose names are never read. */
export interface OpenBlockerRow {
    blockedId: string;
    /** Null for one the reader does not see. */
    blocker: { id: string; number: number; title: string; keyPrefix: string } | null;
    total: number;
    hidden: number;
}

/** `b` still holds others up: live, neither done nor cancelled, in a live project (`bp`), whoever may see it. */
const STILL_BLOCKS = Prisma.sql`b."deletedAt" IS NULL AND bp."deletedAt" IS NULL AND b."stateCategory" IN ('BACKLOG', 'UNSTARTED', 'STARTED')`;

export class WorkItemRelationRepository {
    /** True when `fromId` already reaches `toId` through BLOCKS edges. */
    static async blocksPathExists(db: PrismaTx, ctx: RequestContext, fromId: string, toId: string): Promise<boolean> {
        const rows = await db.$queryRaw<Array<{ hit: number }>>`
            WITH RECURSIVE reach AS (
                SELECT "toId" AS id FROM pm."WorkItemRelation"
                 WHERE "tenantId" = ${ctx.tenantId} AND "type" = 'BLOCKS' AND "fromId" = ${fromId}
                UNION
                SELECT e."toId" FROM pm."WorkItemRelation" e
                  JOIN reach ON e."fromId" = reach.id
                 WHERE e."tenantId" = ${ctx.tenantId} AND e."type" = 'BLOCKS'
            )
            SELECT 1 AS hit FROM reach WHERE id = ${toId} LIMIT 1`;
        return rows.length > 0;
    }

    /**
     * The ids among `candidateIds` that `fromId` reaches through BLOCKS
     * relations between LIVE items (A15; Islestone's decision 194: a pushed
     * item must be downstream of the dragged one). The cycle check's recursive
     * `UNION`, walking only relations whose far end is not deleted: a deleted
     * item carries no schedule, so it relays nothing.
     */
    static async liveBlocksReach(db: PrismaTx, ctx: RequestContext, fromId: string, candidateIds: readonly string[]): Promise<Set<string>> {
        if (candidateIds.length === 0) return new Set();
        const rows = await db.$queryRaw<Array<{ id: string }>>`
            WITH RECURSIVE reach AS (
                SELECT e."toId" AS id FROM pm."WorkItemRelation" e
                  JOIN pm."WorkItem" w ON w."id" = e."toId" AND w."tenantId" = e."tenantId"
                 WHERE e."tenantId" = ${ctx.tenantId} AND e."type" = 'BLOCKS' AND e."fromId" = ${fromId} AND w."deletedAt" IS NULL
                UNION
                SELECT e."toId" FROM pm."WorkItemRelation" e
                  JOIN reach ON e."fromId" = reach.id
                  JOIN pm."WorkItem" w ON w."id" = e."toId" AND w."tenantId" = e."tenantId"
                 WHERE e."tenantId" = ${ctx.tenantId} AND e."type" = 'BLOCKS' AND w."deletedAt" IS NULL
            )
            SELECT id FROM reach WHERE id = ANY(${[...new Set(candidateIds)]}::text[])`;
        return new Set(rows.map((r) => r.id));
    }

    static async find(db: PrismaTx, ctx: RequestContext, type: WorkItemRelationType, fromId: string, toId: string) {
        return db.workItemRelation.findFirst({ where: { tenantId: ctx.tenantId, type, fromId, toId }, select: { id: true } });
    }


    /** The relation `fromId` has as a duplicate, if any. */
    static async duplicateOf(db: PrismaTx, ctx: RequestContext, fromId: string) {
        return db.workItemRelation.findFirst({ where: { tenantId: ctx.tenantId, type: 'DUPLICATES', fromId }, select: { id: true, toId: true } });
    }


    /** Whether any item duplicates `toId` (it is an original). */
    static async isDuplicated(db: PrismaTx, ctx: RequestContext, toId: string): Promise<boolean> {
        const row = await db.workItemRelation.findFirst({ where: { tenantId: ctx.tenantId, type: 'DUPLICATES', toId }, select: { id: true } });
        return row !== null;
    }


    static async create(db: PrismaTx, ctx: RequestContext, data: { type: WorkItemRelationType; fromId: string; toId: string }) {
        const row = await db.workItemRelation.create({
            data: { tenantId: ctx.tenantId, createdByUserId: ctx.userId, ...data },
            select: { id: true, type: true, fromId: true, toId: true, createdAt: true },
        });
        recordNotice(db, ctx.tenantId, ...itemPartNotices('relations', [data.fromId, data.toId]));
        return row;
    }


    /** The relation, only when `workItemId` is one of its ends (unlink is scoped to the item). */
    static async getForItem(db: PrismaTx, ctx: RequestContext, workItemId: string, relationId: string) {
        return db.workItemRelation.findFirst({
            where: { id: relationId, tenantId: ctx.tenantId, OR: [{ fromId: workItemId }, { toId: workItemId }] },
            select: { id: true, type: true, fromId: true, toId: true },
        });
    }


    static async delete(db: PrismaTx, ctx: RequestContext, relation: { id: string; fromId: string; toId: string }) {
        const result = await db.workItemRelation.deleteMany({ where: { id: relation.id, tenantId: ctx.tenantId } });
        if (result.count > 0) recordNotice(db, ctx.tenantId, ...itemPartNotices('relations', [relation.fromId, relation.toId]));
        return result;
    }


    /**
     * Both directions of an item's relations. The other end comes back with its
     * deleted state and project; the caller hides an end the reader may not see.
     */
    static async listForItem(db: PrismaTx, ctx: RequestContext, workItemId: string) {
        const [outgoing, incoming] = await Promise.all([
            db.workItemRelation.findMany({
                where: { tenantId: ctx.tenantId, fromId: workItemId },
                orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
                take: RELATION_LIST_TAKE,
                select: { id: true, type: true, fromId: true, toId: true, createdAt: true, to: { select: END_SELECT } },
            }),
            db.workItemRelation.findMany({
                where: { tenantId: ctx.tenantId, toId: workItemId },
                orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
                take: RELATION_LIST_TAKE,
                select: { id: true, type: true, fromId: true, toId: true, createdAt: true, from: { select: END_SELECT } },
            }),
        ]);
        return { outgoing, incoming };
    }


    /**
     * Every blocks relation with either end among `ids` (the timeline, A15),
     * at most `take` (the caller asks one past its limit to refuse rather than
     * cut). Served by `@@unique([tenantId, fromId, type, toId])` and
     * `@@index([tenantId, toId, type])`. Ends are not filtered here: the
     * caller keeps only the ends the reader may see.
     */
    static async blocksTouching(db: PrismaTx, ctx: RequestContext, ids: readonly string[], take: number) {
        if (ids.length === 0) return [];
        return db.workItemRelation.findMany({
            where: { tenantId: ctx.tenantId, type: 'BLOCKS', OR: [{ fromId: { in: [...ids] } }, { toId: { in: [...ids] } }] },
            orderBy: { id: 'asc' },
            take,
            select: { id: true, fromId: true, toId: true },
        });
    }

    /** How many blocks relations touch `ids`: the count a too-large timeline answers with. */
    static async countBlocksTouching(db: PrismaTx, ctx: RequestContext, ids: readonly string[]): Promise<number> {
        if (ids.length === 0) return 0;
        return db.workItemRelation.count({
            where: { tenantId: ctx.tenantId, type: 'BLOCKS', OR: [{ fromId: { in: [...ids] } }, { toId: { in: [...ids] } }] },
        });
    }

    /** The ids among `ids` the reader may see (live, visible project). */
    static async visibleIds(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, ids: readonly string[]): Promise<Set<string>> {
        if (ids.length === 0) return new Set();
        const rows = await db.workItem.findMany({
            where: { tenantId: ctx.tenantId, id: { in: [...ids] }, deletedAt: null, AND: [projectVisibilityWhere(v, { includeArchived: true })] },
            take: ids.length,
            select: { id: true },
        });
        return new Set(rows.map((r) => r.id));
    }

    /**
     * The open items of a project that an open item blocks, wherever that one
     * is (7.4a), the first due first; at most `take`, with the total. The
     * caller has asked whether the project is visible. The relation is a
     * correlated scalar subquery, never `EXISTS`, for the reason
     * `WorkItemTransitionRepository`'s completions give.
     */
    static async blockedItems(db: PrismaTx, ctx: RequestContext, projectId: string, take: number): Promise<BlockedItemRow[]> {
        return db.$queryRaw<BlockedItemRow[]>(Prisma.sql`
            SELECT w."id", w."number", w."title", p."keyPrefix", w."dueDate", (count(*) OVER ())::int AS "total"
              FROM "pm"."WorkItem" w
              JOIN "pm"."Project" p ON p."tenantId" = ${ctx.tenantId} AND p."id" = w."projectId" AND p."deletedAt" IS NULL
             WHERE w."tenantId" = ${ctx.tenantId} AND w."projectId" = ${projectId} AND w."deletedAt" IS NULL
               AND w."stateCategory" IN ('BACKLOG', 'UNSTARTED', 'STARTED')
               AND (SELECT 1 FROM "pm"."WorkItemRelation" r
                      JOIN "pm"."WorkItem" b ON b."tenantId" = r."tenantId" AND b."id" = r."fromId"
                      JOIN "pm"."Project" bp ON bp."tenantId" = b."tenantId" AND bp."id" = b."projectId"
                     WHERE r."tenantId" = ${ctx.tenantId} AND r."toId" = w."id" AND r."type" = 'BLOCKS' AND ${STILL_BLOCKS} LIMIT 1) IS NOT NULL
             ORDER BY w."dueDate" ASC NULLS LAST, w."number" ASC
             LIMIT ${take}`);
    }

    /**
     * The open items that block each of `ids`, at most `each` for one, the
     * first due first, those the reader sees before those they do not.
     */
    static async openBlockersOf(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, ids: readonly string[], each: number): Promise<OpenBlockerRow[]> {
        if (ids.length === 0) return [];
        const all = v.kind === 'ALL';
        const granted = v.kind === 'GRANTED' ? [...v.projectIds] : [];
        const rows = await db.$queryRaw<Array<{ blockedId: string; id: string; number: number; title: string | null; keyPrefix: string; total: number; hidden: number }>>(Prisma.sql`
            WITH o AS (
                SELECT r."toId" AS "blockedId", b."id", b."number", b."title", bp."keyPrefix", b."dueDate", (${all}::boolean OR b."projectId" = ANY(${granted}::text[])) AS "visible"
                  FROM "pm"."WorkItemRelation" r
                  JOIN "pm"."WorkItem" b ON b."tenantId" = r."tenantId" AND b."id" = r."fromId"
                  JOIN "pm"."Project" bp ON bp."tenantId" = b."tenantId" AND bp."id" = b."projectId"
                 WHERE r."tenantId" = ${ctx.tenantId} AND r."toId" = ANY(${[...ids]}::text[]) AND r."type" = 'BLOCKS' AND ${STILL_BLOCKS}
            ), n AS (
                SELECT o.*, row_number() OVER (PARTITION BY o."blockedId" ORDER BY o."visible" DESC, o."dueDate" ASC NULLS LAST, o."number", o."id") AS "ord",
                       (count(*) OVER a)::int AS "total", (count(*) FILTER (WHERE NOT o."visible") OVER a)::int AS "hidden"
                  FROM o
                WINDOW a AS (PARTITION BY o."blockedId")
            )
            SELECT n."blockedId", n."id", n."number", CASE WHEN n."visible" THEN n."title" END AS "title", n."keyPrefix", n."total", n."hidden"
              FROM n
             WHERE n."ord" <= ${each}
             ORDER BY n."blockedId", n."ord"`);
        return rows.map(({ blockedId, total, hidden, title, ...b }) => ({ blockedId, blocker: title === null ? null : { ...b, title }, total, hidden }));
    }
}
