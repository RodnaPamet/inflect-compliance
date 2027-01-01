/**
 * The PM module's projects and their key prefixes and sequences (Islestone
 * module A2; Islestone's `ProjectRepository.ts`, same licensor; search and
 * the roadmap arrive with their areas; A14 the due date, A16 the initiative,
 * A20b the billable default, A20 the tombstone, 6.3f the agents' budget).
 *
 * Reads carry the caller's project visibility (`projectRowVisibilityWhere`),
 * so a guest sees only granted projects and a deleted project reads as absent.
 * A tombstone (`purgedAt`, what the purge leaves of a project time names) is
 * read by `labelsForTime` alone.
 */
import { Prisma } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';
import { recordNotice } from '@/lib/pm/live/collector';
import { containsPattern } from '@/lib/db/like-text';
import { SEARCH_ROW_CAP, prefixPattern } from '@/lib/pm/search/query';
import type { RequestContext } from '@/app-layer/types';
import { deletedProjectVisibilityWhere, projectRowVisibilityWhere, projectVisibilityArgs, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { projectNotices } from './work-item-notices';
import { escapeLike } from '@/lib/db/like-text';

export const PROJECT_LIST_TAKE = 200;
/** How many projects of one team are read to say what keeps it from being deleted; past it the count is a floor. */
const PROJECT_OF_TEAM_TAKE = 2_000;
/** The rows of one read of Settings' deleted projects. */
export const DELETED_PROJECTS_TAKE = 200;
/** How many prefixes alike are read to find a free one: far above the samples one workspace makes. */
const PREFIXES_TAKE = 5_000;

export const projectSelect = {
    id: true,
    teamId: true,
    name: true,
    keyPrefix: true,
    initiativeId: true,
    dueDate: true,
    timeBillableByDefault: true,
    isSample: true,
    /** Shown beside the name (8.4d); who sees the project is `policies/pm/project-visibility.ts`'s to say. */
    isPrivate: true,
    version: true,
    archivedAt: true,
    deletedAt: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.ProjectSelect;

/** The roadmap's project scope (A16e, `roadmapProjects`). */
export interface RoadmapProjectScope {
    initiativeIds: readonly string[];
    /** Also the projects naming no live initiative (the "No initiative" row). */
    unlinked: boolean;
    /** Every live initiative of the workspace: a project naming another (a deleted one) is unlinked. */
    liveInitiativeIds: readonly string[];
    teamId?: string;
}

function roadmapProjectWhere(ctx: RequestContext, v: ProjectVisibility, scope: RoadmapProjectScope): Prisma.ProjectWhereInput | null {
    const or: Prisma.ProjectWhereInput[] = [];
    if (scope.initiativeIds.length > 0) or.push({ initiativeId: { in: [...scope.initiativeIds] } });
    if (scope.unlinked) {
        or.push({ initiativeId: null });
        or.push({ initiativeId: scope.liveInitiativeIds.length > 0 ? { notIn: [...scope.liveInitiativeIds] } : { not: null } });
    }
    if (or.length === 0) return null;
    return {
        tenantId: ctx.tenantId,
        ...(scope.teamId ? { teamId: scope.teamId } : {}),
        AND: [projectRowVisibilityWhere(v, { includeArchived: true }), { OR: or }],
    };
}

/**
 * A project that is not a tombstone always has a team (CHECK
 * `Project_team_unless_tombstone`; Islestone's owner decision 305). Every read
 * here that leaves tombstones out returns its rows through this, so callers
 * keep a `string` team.
 */
export function withTeam<T extends { teamId: string | null }>(row: T): T & { teamId: string } {
    if (row.teamId === null) throw new Error('A project that is not a tombstone has no team (Project_team_unless_tombstone)');
    return row as T & { teamId: string };
}

/** One search row (`ProjectRepository.findSearchRows`, after `searchNameIds`). */
export interface ProjectSearchRow {
    id: string;
    name: string;
    keyPrefix: string;
}

export class ProjectRepository {
    /**
     * Live, visible, unarchived projects whose name holds the query
     * (substring, `Project_search_name_trgm`) or all of its words (full text
     * through `pm.pm_bg_en`, `Project_search_name_fts`), or whose key
     * prefix is the query, as ids in candidate order (prefix, exact name,
     * name prefix, rank, similarity, id); bounded by `limit` (at most
     * `SEARCH_ROW_CAP`, which the function also caps). The read is the
     * SECURITY DEFINER function `search_project_names` (Islestone's decision
     * 245): it reads the workspace from `app.tenant_id` and
     * filters it, `deletedAt`, `archivedAt` and visibility itself. The query
     * and the patterns are bind parameters.
     */
    static async searchNameIds(
        db: PrismaTx,
        _ctx: RequestContext,
        v: ProjectVisibility,
        query: string,
        opts: { limit: number },
    ): Promise<Array<{ id: string; ordinal: number }>> {
        const limit = Math.min(Math.max(1, Math.floor(opts.limit)), SEARCH_ROW_CAP);
        const rows = await db.$queryRaw<Array<{ id: string; ordinal: number }>>(Prisma.sql`
            SELECT t."id", t."ordinal"
              FROM "pm"."search_project_names"(${query}::text, ${containsPattern(query)}::text, ${prefixPattern(query)}::text,
                                        ${projectVisibilityArgs(v)}, ${limit}::integer) t
             ORDER BY t."ordinal"`);
        return rows.map((r) => ({ id: r.id, ordinal: Number(r.ordinal) }));
    }

    /**
     * The search rows of projects found by `searchNameIds`: live, visible,
     * unarchived, by id, under row-level security; at most `SEARCH_ROW_CAP`.
     */
    static async findSearchRows(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, ids: readonly string[]): Promise<ProjectSearchRow[]> {
        if (ids.length === 0) return [];
        return db.project.findMany({
            where: { tenantId: ctx.tenantId, id: { in: [...ids] }, AND: [projectRowVisibilityWhere(v)] },
            take: SEARCH_ROW_CAP,
            select: { id: true, name: true, keyPrefix: true },
        });
    }

    /**
     * The projects whose records a search offers the caller: live, visible and
     * unarchived, by id, the newest first (6.5c). It narrows a search by meaning;
     * what is shown is decided by `findSearchRows` of the items and pages.
     */
    static async searchableIds(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, take: number): Promise<string[]> {
        const rows = await db.project.findMany({
            where: { tenantId: ctx.tenantId, AND: [projectRowVisibilityWhere(v)] },
            orderBy: { id: 'desc' },
            take,
            select: { id: true },
        });
        return rows.map((r) => r.id);
    }

    static async list(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, opts: { teamId?: string; includeArchived?: boolean } = {}) {
        const rows = await db.project.findMany({
            where: {
                tenantId: ctx.tenantId,
                ...(opts.teamId ? { teamId: opts.teamId } : {}),
                AND: [projectRowVisibilityWhere(v, { includeArchived: opts.includeArchived })],
            },
            orderBy: [{ name: 'asc' }, { id: 'asc' }],
            take: PROJECT_LIST_TAKE,
            select: projectSelect,
        });
        return rows.map(withTeam);
    }

    /** A visible project (archived ones included: they stay readable). */
    static async getVisible(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, id: string) {
        const row = await db.project.findFirst({
            where: { id, tenantId: ctx.tenantId, AND: [projectRowVisibilityWhere(v, { includeArchived: true })] },
            select: projectSelect,
        });
        return row ? withTeam(row) : null;
    }

    /** The visible projects among `ids` (archived ones included), in id order (the calendar, A17). */
    static async visibleByIds(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, ids: readonly string[]) {
        if (ids.length === 0) return [];
        const rows = await db.project.findMany({
            where: { id: { in: [...ids] }, tenantId: ctx.tenantId, AND: [projectRowVisibilityWhere(v, { includeArchived: true })] },
            orderBy: { id: 'asc' },
            take: ids.length,
            select: projectSelect,
        });
        return rows.map(withTeam);
    }

    /** Any project of the workspace, a deleted one included (restore); never a tombstone, which only time reads. */
    static async getAny(db: PrismaTx, ctx: RequestContext, id: string) {
        const row = await db.project.findFirst({ where: { id, tenantId: ctx.tenantId, purgedAt: null }, select: projectSelect });
        return row ? withTeam(row) : null;
    }

    /** The visible projects deleted since `since`, the last deleted first, one more than a page to tell whether there are more (f5). */
    static async listDeleted(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, since: Date) {
        return db.project.findMany({
            where: { tenantId: ctx.tenantId, AND: [deletedProjectVisibilityWhere(v, since)] },
            orderBy: [{ deletedAt: 'desc' }, { id: 'desc' }],
            take: DELETED_PROJECTS_TAKE + 1,
            select: { id: true, name: true, keyPrefix: true, isPrivate: true, deletedAt: true, deletedByUserId: true },
        });
    }

    /** Every project that names a team, whoever sees it: what `deleteTeam` refuses with. A tombstone names none. */
    static async listOfTeam(db: PrismaTx, ctx: RequestContext, teamId: string) {
        return db.project.findMany({
            where: { tenantId: ctx.tenantId, teamId },
            orderBy: [{ name: 'asc' }, { id: 'asc' }],
            take: PROJECT_OF_TEAM_TAKE,
            select: { id: true, name: true, keyPrefix: true, archivedAt: true, deletedAt: true },
        });
    }

    /** Lock the project row for the rest of the transaction. */
    static async lock(db: PrismaTx, ctx: RequestContext, id: string): Promise<boolean> {
        const rows = await db.$queryRaw<{ id: string }[]>`
            SELECT "id" FROM pm."Project" WHERE "id" = ${id} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
        return rows.length === 1;
    }

    /** Whether a prefix has ever been used in the workspace (prefixes are never reused). */
    static async prefixTaken(db: PrismaTx, ctx: RequestContext, prefix: string): Promise<boolean> {
        const row = await db.projectKeyPrefix.findUnique({
            where: { tenantId_prefix: { tenantId: ctx.tenantId, prefix } },
            select: { prefix: true },
        });
        return row !== null;
    }

    /** Whether the workspace has a sample project that is not deleted, archived or not, whoever asks (8.2). */
    static async hasSample(db: PrismaTx, ctx: RequestContext): Promise<boolean> {
        return (await db.project.findFirst({ where: { tenantId: ctx.tenantId, isSample: true, deletedAt: null }, select: { id: true } })) !== null;
    }

    /** The team a sample project was made with; null for any other project (8.2). */
    static async sampleTeamOf(db: PrismaTx, ctx: RequestContext, projectId: string): Promise<string | null> {
        const row = await db.project.findFirst({ where: { id: projectId, tenantId: ctx.tenantId, isSample: true }, select: { teamId: true } });
        return row?.teamId ?? null;
    }

    /**
     * A purged sample leaves no count of its items (8.2). A sequence outlives its
     * project so that no number is written twice, and with the project's row goes
     * the word that it was a sample; `hasNumberedItems` would then take the
     * examples for the workspace's work. The prefix stays spent, so the numbers
     * cannot come again.
     */
    static async forgetSampleNumbers(db: PrismaTx, ctx: RequestContext, projectId: string): Promise<void> {
        await db.projectKeySequence.updateMany({ where: { projectId, tenantId: ctx.tenantId }, data: { lastValue: 0 } });
    }

    /** Whether a work item was ever numbered in a project other than `exceptProjectId`, purged ones included; a sample's do not count (8.2). */
    static async hasNumberedItems(db: PrismaTx, ctx: RequestContext, exceptProjectId: string): Promise<boolean> {
        const [row] = await db.$queryRaw<Array<{ found: boolean }>>`
            SELECT EXISTS (SELECT 1 FROM pm."ProjectKeySequence" s
                             LEFT JOIN pm."Project" p ON p."id" = s."projectId" AND p."tenantId" = s."tenantId"
                            WHERE s."tenantId" = ${ctx.tenantId} AND s."projectId" <> ${exceptProjectId} AND s."lastValue" > 0
                              AND p."isSample" IS NOT TRUE) AS "found"`;
        return row!.found;
    }

    /** Every prefix the workspace has held that begins with `start`, at most `PREFIXES_TAKE`. */
    static async prefixesFrom(db: PrismaTx, ctx: RequestContext, start: string): Promise<string[]> {
        const rows = await db.projectKeyPrefix.findMany({ where: { tenantId: ctx.tenantId, prefix: { startsWith: escapeLike(start) } }, take: PREFIXES_TAKE, select: { prefix: true } });
        return rows.map((r) => r.prefix);
    }

    /** The project a prefix (current or retired) belongs to. */
    static async projectIdForPrefix(db: PrismaTx, ctx: RequestContext, prefix: string) {
        return db.projectKeyPrefix.findUnique({
            where: { tenantId_prefix: { tenantId: ctx.tenantId, prefix } },
            select: { projectId: true, retiredAt: true },
        });
    }

    /** The projects these prefixes, current or retired, belong to, by prefix, of those that are visible; an archived one is. */
    static async visibleByPrefixes(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, prefixes: readonly string[]): Promise<Map<string, string>> {
        const rows = await db.projectKeyPrefix.findMany({
            where: { tenantId: ctx.tenantId, prefix: { in: [...prefixes] } },
            take: prefixes.length,
            select: { prefix: true, projectId: true },
        });
        if (rows.length === 0) return new Map();
        const seen = await db.project.findMany({
            where: { tenantId: ctx.tenantId, id: { in: rows.map((r) => r.projectId) }, AND: [projectRowVisibilityWhere(v, { includeArchived: true })] },
            take: rows.length,
            select: { id: true },
        });
        const ids = new Set(seen.map((p) => p.id));
        return new Map(rows.flatMap((r) => (ids.has(r.projectId) ? [[r.prefix, r.projectId] as const] : [])));
    }

    /**
     * A project with its first prefix and an empty key sequence, in the caller's
     * transaction. `prefixFrom` is the project the prefix is taken back from
     * (`releasePrefix` came first): its row then names this one, and so do the
     * numbers items moved out of there left behind.
     */
    static async create(
        db: PrismaTx,
        ctx: RequestContext,
        data: { teamId: string; name: string; keyPrefix: string; dueDate?: Date | null; initiativeId?: string | null; isSample?: boolean; prefixFrom?: string | null; isPrivate?: boolean },
    ) {
        const project = await db.project.create({
            data: { tenantId: ctx.tenantId, teamId: data.teamId, name: data.name, keyPrefix: data.keyPrefix, dueDate: data.dueDate ?? null, initiativeId: data.initiativeId ?? null, isSample: data.isSample ?? false, isPrivate: data.isPrivate ?? false },
            select: projectSelect,
        });
        if (data.prefixFrom) {
            await db.projectKeyPrefix.updateMany({ where: { tenantId: ctx.tenantId, prefix: data.keyPrefix, projectId: data.prefixFrom }, data: { projectId: project.id, retiredAt: null } });
            await db.workItemKeyAlias.updateMany({ where: { tenantId: ctx.tenantId, projectId: data.prefixFrom }, data: { projectId: project.id } });
        } else {
            await db.projectKeyPrefix.create({ data: { tenantId: ctx.tenantId, prefix: data.keyPrefix, projectId: project.id } });
        }
        await db.projectKeySequence.create({ data: { tenantId: ctx.tenantId, projectId: project.id, lastValue: 0 } });
        recordNotice(db, ctx.tenantId, { kind: 'project', op: 'upsert', id: project.id, version: project.version });
        return withTeam(project);
    }

    /**
     * A deleted or purged project gives up its prefix (f4: a new import of the
     * source whose undone import made it takes it back): what is left of it, in
     * Recently deleted or on timesheets, reads `spare` from now on. Returns
     * whether it still read `prefix`; a project deleted outright has no row.
     */
    static async releasePrefix(db: PrismaTx, ctx: RequestContext, projectId: string, prefix: string, spare: string): Promise<boolean> {
        const result = await db.project.updateMany({
            where: { id: projectId, tenantId: ctx.tenantId, keyPrefix: prefix, deletedAt: { not: null } },
            data: { keyPrefix: spare, version: { increment: 1 } },
        });
        if (result.count === 0) return false;
        await db.projectKeyPrefix.create({ data: { tenantId: ctx.tenantId, prefix: spare, projectId } });
        recordNotice(db, ctx.tenantId, ...projectNotices([projectId]));
        return true;
    }

    /** Rename, re-prefix and/or re-date. A prefix change retires the old prefix row. */
    static async update(
        db: PrismaTx,
        ctx: RequestContext,
        id: string,
        data: { name?: string; keyPrefix?: string; previousPrefix?: string; dueDate?: Date | null },
    ) {
        const result = await db.project.updateMany({
            where: { id, tenantId: ctx.tenantId, deletedAt: null },
            data: {
                ...(data.name !== undefined ? { name: data.name } : {}),
                ...(data.keyPrefix !== undefined ? { keyPrefix: data.keyPrefix } : {}),
                ...(data.dueDate !== undefined ? { dueDate: data.dueDate } : {}),
                version: { increment: 1 },
            },
        });
        if (result.count === 1 && data.keyPrefix !== undefined && data.previousPrefix !== undefined) {
            await db.projectKeyPrefix.updateMany({
                where: { tenantId: ctx.tenantId, prefix: data.previousPrefix, projectId: id },
                data: { retiredAt: new Date() },
            });
            await db.projectKeyPrefix.create({ data: { tenantId: ctx.tenantId, prefix: data.keyPrefix, projectId: id } });
        }
        if (result.count > 0) recordNotice(db, ctx.tenantId, ...projectNotices([id]));
        return result;
    }

    /**
     * The due date a project template gives the project it makes (A14;
     * Islestone's decision 188), in `createProject`'s own transaction: part of
     * the create, so the version does not move.
     */
    static async setDueDateAtCreate(db: PrismaTx, ctx: RequestContext, id: string, dueDate: Date) {
        const result = await db.project.updateMany({ where: { id, tenantId: ctx.tenantId, deletedAt: null }, data: { dueDate } });
        if (result.count > 0) recordNotice(db, ctx.tenantId, ...projectNotices([id]));
        return result;
    }

    /**
     * Name the project's initiative, or clear it: a versioned write of
     * a live project; `expectedVersion` (from `If-Match`) must match when
     * given. Returns the rows changed.
     */
    static async setInitiative(db: PrismaTx, ctx: RequestContext, id: string, expectedVersion: number | undefined, initiativeId: string | null): Promise<number> {
        const r = await db.project.updateMany({
            where: { id, tenantId: ctx.tenantId, deletedAt: null, ...(expectedVersion !== undefined ? { version: expectedVersion } : {}) },
            data: { initiativeId, version: { increment: 1 } },
        });
        if (r.count > 0) recordNotice(db, ctx.tenantId, ...projectNotices([id]));
        return r.count;
    }

    /**
     * Whether new time entries on the project are billable by default (A20b;
     * Islestone's decision 271): a versioned write; 0 rows when the version
     * moved or the project is deleted.
     */
    static async setTimeBillableByDefault(db: PrismaTx, ctx: RequestContext, id: string, expectedVersion: number, value: boolean): Promise<number> {
        const r = await db.project.updateMany({
            where: { id, tenantId: ctx.tenantId, deletedAt: null, version: expectedVersion },
            data: { timeBillableByDefault: value, version: { increment: 1 } },
        });
        if (r.count > 0) recordNotice(db, ctx.tenantId, ...projectNotices([id]));
        return r.count;
    }

    /**
     * The project's monthly token budget for agents' runs (6.3f), apart from
     * `projectSelect`: only whoever may edit the project reads it.
     */
    static async agentBudget(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, id: string) {
        return db.project.findFirst({
            where: { id, tenantId: ctx.tenantId, AND: [projectRowVisibilityWhere(v, { includeArchived: true })] },
            select: { name: true, archivedAt: true, agentMonthlyTokenBudget: true },
        });
    }

    /** Set or clear that budget; the caller holds the row's lock. */
    static async setAgentBudget(db: PrismaTx, ctx: RequestContext, id: string, budget: number | null): Promise<void> {
        const r = await db.project.updateMany({
            where: { id, tenantId: ctx.tenantId, deletedAt: null },
            data: { agentMonthlyTokenBudget: budget, version: { increment: 1 } },
        });
        if (r.count > 0) recordNotice(db, ctx.tenantId, ...projectNotices([id]));
    }

    /**
     * The projects Time totals and the export name: any row of the workspace
     * among `ids`, deleted ones and tombstones included (A20b; time stays with
     * the project it was recorded in). A tombstone's team is null.
     */
    static async labelsForTime(db: PrismaTx, ctx: RequestContext, ids: readonly string[]) {
        if (ids.length === 0) return [];
        return db.project.findMany({
            where: { tenantId: ctx.tenantId, id: { in: [...ids] } },
            take: ids.length,
            select: { id: true, name: true, keyPrefix: true, teamId: true, deletedAt: true },
        });
    }

    /** The live, visible projects of the given initiatives (the list's `initiativeId` and `goalId` filters, A16b). */
    static async idsOfInitiatives(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, initiativeIds: readonly string[], take: number): Promise<string[]> {
        if (initiativeIds.length === 0) return [];
        const rows = await db.project.findMany({
            where: { tenantId: ctx.tenantId, initiativeId: { in: [...initiativeIds] }, AND: [projectRowVisibilityWhere(v, { includeArchived: true })] },
            orderBy: { id: 'asc' },
            take,
            select: { id: true },
        });
        return rows.map((r) => r.id);
    }

    /** The live, visible projects (archived ones included) of the given initiatives, each with its initiative (their progress), at most `take`. */
    static async linksOfInitiatives(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, initiativeIds: readonly string[], take: number): Promise<Array<{ id: string; initiativeId: string }>> {
        if (initiativeIds.length === 0) return [];
        const rows = await db.project.findMany({
            where: { tenantId: ctx.tenantId, initiativeId: { in: [...initiativeIds] }, AND: [projectRowVisibilityWhere(v, { includeArchived: true })] },
            orderBy: { id: 'asc' },
            take,
            select: { id: true, initiativeId: true },
        });
        return rows.flatMap((r) => (r.initiativeId ? [{ id: r.id, initiativeId: r.initiativeId }] : []));
    }

    /**
     * The roadmap's projects (A16e): the live, visible projects (archived ones
     * included) of the given initiatives, and, with `unlinked`, those naming
     * no live initiative (none, or one of `liveInitiativeIds` is not theirs:
     * a deleted initiative shows as none). Narrowed to one team when asked.
     * By name, then id; at most `take`.
     */
    static async roadmapProjects(
        db: PrismaTx,
        ctx: RequestContext,
        v: ProjectVisibility,
        scope: RoadmapProjectScope,
        take: number,
    ) {
        const where = roadmapProjectWhere(ctx, v, scope);
        if (!where) return [];
        const rows = await db.project.findMany({
            where,
            orderBy: [{ name: 'asc' }, { id: 'asc' }],
            take,
            select: { id: true, name: true, keyPrefix: true, teamId: true, initiativeId: true, dueDate: true, archivedAt: true },
        });
        return rows.map(withTeam);
    }

    /** How many projects `roadmapProjects` would read with no limit: the count a refusal names. */
    static async countRoadmapProjects(
        db: PrismaTx,
        ctx: RequestContext,
        v: ProjectVisibility,
        scope: RoadmapProjectScope,
    ): Promise<number> {
        const where = roadmapProjectWhere(ctx, v, scope);
        return where ? db.project.count({ where }) : 0;
    }

    /** An initiative's live, visible projects (archived ones included), by name. */
    static async listOfInitiative(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, initiativeId: string) {
        const rows = await db.project.findMany({
            where: { tenantId: ctx.tenantId, initiativeId, AND: [projectRowVisibilityWhere(v, { includeArchived: true })] },
            orderBy: [{ name: 'asc' }, { id: 'asc' }],
            take: PROJECT_LIST_TAKE,
            select: projectSelect,
        });
        return rows.map(withTeam);
    }

    /** How many projects (deleted ones included) name the given initiatives: what a purge unlinks. */
    static async countNamingInitiatives(db: PrismaTx, ctx: RequestContext, initiativeIds: readonly string[]): Promise<number> {
        if (initiativeIds.length === 0) return 0;
        return db.project.count({ where: { tenantId: ctx.tenantId, initiativeId: { in: [...initiativeIds] } } });
    }

    static async setArchived(db: PrismaTx, ctx: RequestContext, id: string, archivedAt: Date | null) {
        const result = await db.project.updateMany({
            where: { id, tenantId: ctx.tenantId, deletedAt: null },
            data: { archivedAt, version: { increment: 1 } },
        });
        if (result.count > 0) recordNotice(db, ctx.tenantId, ...projectNotices([id]));
        return result;
    }

    static async softDelete(db: PrismaTx, ctx: RequestContext, id: string) {
        const result = await db.project.updateMany({
            where: { id, tenantId: ctx.tenantId, deletedAt: null },
            data: { deletedAt: new Date(), deletedByUserId: ctx.userId, version: { increment: 1 } },
        });
        if (result.count > 0) recordNotice(db, ctx.tenantId, ...projectNotices([id]));
        return result;
    }

    static async restore(db: PrismaTx, ctx: RequestContext, id: string) {
        const result = await db.project.updateMany({
            where: { id, tenantId: ctx.tenantId, deletedAt: { not: null }, purgedAt: null },
            data: { deletedAt: null, deletedByUserId: null, version: { increment: 1 } },
        });
        if (result.count > 0) recordNotice(db, ctx.tenantId, ...projectNotices([id]));
        return result;
    }

    /**
     * Claim the next number of a project's key sequence, atomically: the upsert
     * compiles to `INSERT … ON CONFLICT DO UPDATE`, and the row lock it takes is
     * held until the item's transaction ends, so a failed create uses no number.
     */
    static async claimNumber(db: PrismaTx, ctx: RequestContext, projectId: string): Promise<number> {
        const seq = await db.projectKeySequence.upsert({
            where: { projectId },
            create: { tenantId: ctx.tenantId, projectId, lastValue: 1 },
            update: { lastValue: { increment: 1 } },
            select: { lastValue: true },
        });
        return seq.lastValue;
    }

    /**
     * An import's kept number (A39a; Islestone's decision 725): `n` itself when
     * the sequence is below it, which raises the sequence to it; else the next
     * number, as `claimNumber`. A number is never written twice: the sequence only
     * rises, and the row lock is held to the transaction's end.
     */
    static async claimKeptNumber(db: PrismaTx, ctx: RequestContext, projectId: string, n: number): Promise<number> {
        const rows = await db.$queryRaw<Array<{ lastValue: number }>>`
            INSERT INTO pm."ProjectKeySequence" AS s ("projectId", "tenantId", "lastValue", "updatedAt")
            VALUES (${projectId}, ${ctx.tenantId}, ${n}, now())
            ON CONFLICT ("projectId") DO UPDATE
               SET "lastValue" = CASE WHEN s."lastValue" < ${n} THEN ${n} ELSE s."lastValue" + 1 END,
                   "updatedAt" = now()
            RETURNING "lastValue"`;
        return rows[0]!.lastValue;
    }

    /** The project's sequence (the last number claimed); 0 when none was. */
    static async lastNumber(db: PrismaTx, ctx: RequestContext, projectId: string): Promise<number> {
        const row = await db.projectKeySequence.findFirst({ where: { projectId, tenantId: ctx.tenantId }, select: { lastValue: true } });
        return row?.lastValue ?? 0;
    }

    /** Raise a project's sequence to another's last number: what was numbered there under the prefix it took back is not numbered again (f4). */
    static async raiseNumbersTo(db: PrismaTx, ctx: RequestContext, projectId: string, fromProjectId: string): Promise<void> {
        const last = await ProjectRepository.lastNumber(db, ctx, fromProjectId);
        await db.projectKeySequence.updateMany({ where: { projectId, tenantId: ctx.tenantId, lastValue: { lt: last } }, data: { lastValue: last } });
    }

    /** Claim `n` consecutive numbers; returns the first of them (Kaneo's batch claim; pattern only). */
    static async claimNumbers(db: PrismaTx, ctx: RequestContext, projectId: string, n: number): Promise<number> {
        const seq = await db.projectKeySequence.upsert({
            where: { projectId },
            create: { tenantId: ctx.tenantId, projectId, lastValue: n },
            update: { lastValue: { increment: n } },
            select: { lastValue: true },
        });
        return seq.lastValue - n + 1;
    }

    /** Lock projects' sequences in id order (moves, placements). */
    static async lockSequences(db: PrismaTx, ctx: RequestContext, projectIds: readonly string[]): Promise<void> {
        for (const id of [...new Set(projectIds)].sort()) {
            // guardrail-allow: n+1 — at most two rows, locked one by one in a fixed order.
            await db.$queryRaw`
                SELECT "projectId" FROM pm."ProjectKeySequence"
                 WHERE "projectId" = ${id} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
        }
    }
}
