/**
 * The PM module's teams and their workflow states (Islestone module A2;
 * Islestone's `TeamRepository.ts`, same licensor).
 *
 * Every query filters by `tenantId` (row-level security also scopes it).
 */
import type { EstimateUnit, Prisma, WorkflowStateCategory } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';
import { recordNotice } from '@/lib/pm/live/collector';
import type { RequestContext } from '@/app-layer/types';
import type { LockedWorkItemIds } from './work-item-locks';
import { itemNotices } from './work-item-notices';
import { escapeLike } from '@/lib/db/like-text';

/** A team's workflow is small; a page this size holds any real one. */
export const TEAM_STATES_TAKE = 100;
export const TEAM_LIST_TAKE = 200;
const TEAM_NAMES_TAKE = 5_000;

const teamSelect = { id: true, name: true, estimateUnit: true, createdAt: true, updatedAt: true } satisfies Prisma.TeamSelect;

const stateSelect = {
    id: true,
    teamId: true,
    name: true,
    category: true,
    sortKey: true,
    isDefault: true,
    archivedAt: true,
} satisfies Prisma.WorkflowStateSelect;

export class TeamRepository {
    static async list(db: PrismaTx, ctx: RequestContext) {
        return db.team.findMany({
            where: { tenantId: ctx.tenantId },
            orderBy: [{ name: 'asc' }, { id: 'asc' }],
            take: TEAM_LIST_TAKE,
            select: teamSelect,
        });
    }

    static async getById(db: PrismaTx, ctx: RequestContext, id: string) {
        return db.team.findFirst({ where: { id, tenantId: ctx.tenantId }, select: teamSelect });
    }

    static async nameTaken(db: PrismaTx, ctx: RequestContext, name: string, exceptId?: string) {
        const row = await db.team.findFirst({
            where: { tenantId: ctx.tenantId, name, ...(exceptId ? { id: { not: exceptId } } : {}) },
            select: { id: true },
        });
        return row !== null;
    }

    /** The teams' names that begin with `start`. */
    static async namesFrom(db: PrismaTx, ctx: RequestContext, start: string): Promise<string[]> {
        const rows = await db.team.findMany({ where: { tenantId: ctx.tenantId, name: { startsWith: escapeLike(start) } }, take: TEAM_NAMES_TAKE, select: { name: true } });
        return rows.map((r) => r.name);
    }

    static async create(db: PrismaTx, ctx: RequestContext, name: string) {
        return db.team.create({ data: { tenantId: ctx.tenantId, name }, select: teamSelect });
    }

    /** Change a team's name and estimate unit (A19a); only the keys given. */
    static async update(db: PrismaTx, ctx: RequestContext, id: string, data: { name?: string; estimateUnit?: EstimateUnit | null }) {
        return db.team.updateMany({ where: { id, tenantId: ctx.tenantId }, data });
    }

    /** The estimate unit of a team (A19a); `undefined` when there is no such team. */
    static async estimateUnitOf(db: PrismaTx, ctx: RequestContext, teamId: string): Promise<EstimateUnit | null | undefined> {
        const row = await db.team.findFirst({ where: { id: teamId, tenantId: ctx.tenantId }, select: { estimateUnit: true } });
        return row ? row.estimateUnit : undefined;
    }

    /** The estimate unit of a project's team (A19a): the field set's estimate rule depends on it. */
    static async estimateUnitOfProject(db: PrismaTx, ctx: RequestContext, projectId: string): Promise<EstimateUnit | null | undefined> {
        const row = await db.project.findFirst({ where: { id: projectId, tenantId: ctx.tenantId }, select: { team: { select: { estimateUnit: true } } } });
        // A tombstone has no team; it takes no estimate.
        return row ? (row.team?.estimateUnit ?? null) : undefined;
    }

    /** Every project naming the team, deleted ones included: they are restorable until the purge. A tombstone names no team, so it never holds one. */
    static async countProjects(db: PrismaTx, ctx: RequestContext, teamId: string) {
        return db.project.count({ where: { tenantId: ctx.tenantId, teamId } });
    }

    static async delete(db: PrismaTx, ctx: RequestContext, id: string) {
        return db.team.deleteMany({ where: { id, tenantId: ctx.tenantId } });
    }

    // ── Workflow states ──────────────────────────────────────────────

    static async listStates(db: PrismaTx, ctx: RequestContext, teamId: string, opts: { includeArchived?: boolean } = {}) {
        return db.workflowState.findMany({
            where: { tenantId: ctx.tenantId, teamId, ...(opts.includeArchived ? {} : { archivedAt: null }) },
            orderBy: [{ sortKey: 'asc' }, { id: 'asc' }],
            take: TEAM_STATES_TAKE,
            select: stateSelect,
        });
    }

    /** The live state a team's items take in `category`: its default, else its first. */
    static async defaultStateOfCategory(db: PrismaTx, ctx: RequestContext, teamId: string, category: WorkflowStateCategory) {
        return db.workflowState.findFirst({
            where: { tenantId: ctx.tenantId, teamId, category, archivedAt: null },
            orderBy: [{ isDefault: 'desc' }, { sortKey: 'asc' }, { id: 'asc' }],
            select: stateSelect,
        });
    }

    /** Every live state of the given teams, in one read (a move across teams). */
    static async liveStatesOfTeams(db: PrismaTx, ctx: RequestContext, teamIds: readonly string[]) {
        if (teamIds.length === 0) return [];
        return db.workflowState.findMany({
            where: { tenantId: ctx.tenantId, teamId: { in: [...teamIds] }, archivedAt: null },
            orderBy: [{ teamId: 'asc' }, { sortKey: 'asc' }, { id: 'asc' }],
            take: teamIds.length * TEAM_STATES_TAKE,
            select: stateSelect,
        });
    }

    static async getState(db: PrismaTx, ctx: RequestContext, id: string) {
        return db.workflowState.findFirst({ where: { id, tenantId: ctx.tenantId }, select: stateSelect });
    }

    static async defaultState(db: PrismaTx, ctx: RequestContext, teamId: string) {
        return db.workflowState.findFirst({
            where: { tenantId: ctx.tenantId, teamId, isDefault: true, archivedAt: null },
            select: stateSelect,
        });
    }

    /** Live state counts by category, for "at least one DONE and one CANCELLED". */
    static async countLiveStatesOfCategory(db: PrismaTx, ctx: RequestContext, teamId: string, category: WorkflowStateCategory) {
        return db.workflowState.count({ where: { tenantId: ctx.tenantId, teamId, category, archivedAt: null } });
    }

    static async lastStateSortKey(db: PrismaTx, ctx: RequestContext, teamId: string): Promise<string | null> {
        const last = await db.workflowState.findFirst({
            where: { tenantId: ctx.tenantId, teamId },
            orderBy: [{ sortKey: 'desc' }, { id: 'desc' }],
            select: { sortKey: true },
        });
        return last?.sortKey ?? null;
    }

    static async createState(
        db: PrismaTx,
        ctx: RequestContext,
        data: { teamId: string; name: string; category: WorkflowStateCategory; sortKey: string; isDefault: boolean },
    ) {
        return db.workflowState.create({ data: { tenantId: ctx.tenantId, ...data }, select: stateSelect });
    }

    static async createStates(
        db: PrismaTx,
        ctx: RequestContext,
        rows: ReadonlyArray<{ teamId: string; name: string; category: WorkflowStateCategory; sortKey: string; isDefault: boolean }>,
    ) {
        return db.workflowState.createMany({ data: rows.map((r) => ({ tenantId: ctx.tenantId, ...r })) });
    }

    static async updateState(
        db: PrismaTx,
        ctx: RequestContext,
        id: string,
        data: { name?: string; sortKey?: string; isDefault?: boolean; archivedAt?: Date | null },
    ) {
        return db.workflowState.updateMany({ where: { id, tenantId: ctx.tenantId }, data });
    }

    static async clearDefault(db: PrismaTx, ctx: RequestContext, teamId: string) {
        return db.workflowState.updateMany({ where: { tenantId: ctx.tenantId, teamId, isDefault: true }, data: { isDefault: false } });
    }

    /** Locks the state row ("lock the state row, then count"). */
    static async lockState(db: PrismaTx, ctx: RequestContext, id: string): Promise<boolean> {
        const rows = await db.$queryRaw<{ id: string }[]>`
            SELECT "id" FROM pm."WorkflowState" WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
        return rows.length === 1;
    }

    /** Every item in the state, live or deleted: the RESTRICT key counts them all. */
    static async countItemsInState(db: PrismaTx, ctx: RequestContext, stateId: string) {
        return db.workItem.count({ where: { tenantId: ctx.tenantId, stateId } });
    }

    /**
     * Move every item in a state (deleted ones included: the key counts them
     * all) to another state of the same team, with the lifecycle timestamps
     * the move writes; `stampStartedAt` sets `startedAt` where none is.
     */
    static async moveItemsToState(
        db: PrismaTx,
        ctx: RequestContext,
        fromStateId: string,
        to: { id: string; category: WorkflowStateCategory },
        effects: { completedAt?: Date | null; cancelledAt?: Date | null; waitingOnUserId?: null },
        stampStartedAt: Date | null,
        locked: LockedWorkItemIds,
    ): Promise<number> {
        // After `WorkItemRepository.lockInState`. The predicate, not the
        // locked ids: this statement's fresh snapshot also catches a row moved
        // into the state by a writer we waited on, which the key would
        // otherwise refuse when the state is deleted.
        const result = await db.workItem.updateMany({
            where: { tenantId: ctx.tenantId, stateId: fromStateId },
            data: { stateId: to.id, stateCategory: to.category, ...effects, version: { increment: 1 } },
        });
        if (stampStartedAt) {
            await db.workItem.updateMany({
                where: { tenantId: ctx.tenantId, stateId: to.id, startedAt: null },
                data: { startedAt: stampStartedAt },
            });
        }
        if (result.count > 0) recordNotice(db, ctx.tenantId, ...itemNotices('upsert', locked));
        return result.count;
    }

    static async deleteState(db: PrismaTx, ctx: RequestContext, id: string) {
        return db.workflowState.deleteMany({ where: { id, tenantId: ctx.tenantId } });
    }
}
