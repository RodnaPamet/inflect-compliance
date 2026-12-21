/**
 * The PM module's projects and their key prefixes and sequences (Islestone
 * module A2; Islestone's `ProjectRepository.ts`, same licensor; search,
 * initiatives, the roadmap, time and tombstones arrive with their areas; A14
 * the due date).
 *
 * Reads carry the caller's project visibility (`projectRowVisibilityWhere`),
 * so a guest sees only granted projects and a deleted project reads as absent.
 */
import type { Prisma } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';
import { recordNotice } from '@/lib/pm/live/collector';
import type { RequestContext } from '@/app-layer/types';
import { projectRowVisibilityWhere, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { projectNotices } from './work-item-notices';

export const PROJECT_LIST_TAKE = 200;

export const projectSelect = {
    id: true,
    teamId: true,
    name: true,
    keyPrefix: true,
    dueDate: true,
    version: true,
    archivedAt: true,
    deletedAt: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.ProjectSelect;

export class ProjectRepository {
    static async list(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, opts: { teamId?: string; includeArchived?: boolean } = {}) {
        return db.project.findMany({
            where: {
                tenantId: ctx.tenantId,
                ...(opts.teamId ? { teamId: opts.teamId } : {}),
                AND: [projectRowVisibilityWhere(v, { includeArchived: opts.includeArchived })],
            },
            orderBy: [{ name: 'asc' }, { id: 'asc' }],
            take: PROJECT_LIST_TAKE,
            select: projectSelect,
        });
    }

    /** A visible project (archived ones included: they stay readable). */
    static async getVisible(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, id: string) {
        return db.project.findFirst({
            where: { id, tenantId: ctx.tenantId, AND: [projectRowVisibilityWhere(v, { includeArchived: true })] },
            select: projectSelect,
        });
    }

    /** Any project row of the workspace, deleted included (restore, purge). */
    static async getAny(db: PrismaTx, ctx: RequestContext, id: string) {
        return db.project.findFirst({ where: { id, tenantId: ctx.tenantId }, select: projectSelect });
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

    /** The project a prefix (current or retired) belongs to. */
    static async projectIdForPrefix(db: PrismaTx, ctx: RequestContext, prefix: string) {
        return db.projectKeyPrefix.findUnique({
            where: { tenantId_prefix: { tenantId: ctx.tenantId, prefix } },
            select: { projectId: true, retiredAt: true },
        });
    }

    /** A project with its first prefix and an empty key sequence, in the caller's transaction. */
    static async create(db: PrismaTx, ctx: RequestContext, data: { teamId: string; name: string; keyPrefix: string; dueDate?: Date | null }) {
        const project = await db.project.create({
            data: { tenantId: ctx.tenantId, teamId: data.teamId, name: data.name, keyPrefix: data.keyPrefix, dueDate: data.dueDate ?? null },
            select: projectSelect,
        });
        await db.projectKeyPrefix.create({ data: { tenantId: ctx.tenantId, prefix: data.keyPrefix, projectId: project.id } });
        await db.projectKeySequence.create({ data: { tenantId: ctx.tenantId, projectId: project.id, lastValue: 0 } });
        recordNotice(db, ctx.tenantId, { kind: 'project', op: 'upsert', id: project.id, version: project.version });
        return project;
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
            where: { id, tenantId: ctx.tenantId, deletedAt: { not: null } },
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
