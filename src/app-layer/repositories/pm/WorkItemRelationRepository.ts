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
import type { WorkItemRelationType } from '@prisma/client';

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

}
