/**
 * The PM module's saved views (Islestone module A5a; Islestone's
 * `SavedViewRepository.ts`, same licensor).
 *
 * Every read carries the visibility rule in its own `where`: the caller's own
 * views, and the SHARED views whose scope is the workspace or a project the
 * caller can see (`projectRowVisibilityWhere`). A personal view is never
 * read for anybody but its creator.
 */
import type { Prisma, SavedViewVisibility, ViewLayout } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';
import { recordNotice } from '@/lib/pm/live/collector';
import type { RequestContext } from '@/app-layer/types';
import { ofTheWorkspace, projectRowVisibilityWhere, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';

/** Views one list returns (one past it marks truncation). */
export const SAVED_VIEW_LIST_CAP = 200;

export const savedViewSelect = {
    id: true,
    name: true,
    visibility: true,
    projectId: true,
    layout: true,
    configJson: true,
    createdByUserId: true,
    createdAt: true,
    updatedAt: true,
    project: { select: { keyPrefix: true, name: true, isPrivate: true } },
} satisfies Prisma.SavedViewSelect;

export type SavedViewRow = Prisma.SavedViewGetPayload<{ select: typeof savedViewSelect }>;

/** `undefined`: every scope; `null`: the workspace's; a string: one project's. */
export type SavedViewScopeFilter = string | null | undefined;

function readableWhere(ctx: RequestContext, v: ProjectVisibility): Prisma.SavedViewWhereInput {
    return {
        tenantId: ctx.tenantId,
        AND: [
            { OR: [{ createdByUserId: ctx.userId }, { visibility: 'SHARED' }] },
            { OR: [...ofTheWorkspace(v), { project: projectRowVisibilityWhere(v, { includeArchived: true }) }] },
        ],
    };
}

/** What a view's notice says of it. */
type NoticedView = Pick<SavedViewRow, 'id' | 'visibility' | 'createdByUserId' | 'projectId'>;

/**
 * A saved view's change notice (Islestone's 4.3a): a personal view's reaches only its
 * owner (`userId`); one that is or was shared reaches every view reader who sees its
 * project (8.4b), if it has one.
 */
function savedViewNotice(
    op: 'upsert' | 'delete',
    view: NoticedView,
    after: SavedViewVisibility,
) {
    const personal = view.visibility === 'PERSONAL' && after === 'PERSONAL';
    return { kind: 'savedView' as const, op, id: view.id, ...(personal ? { userId: view.createdByUserId } : {}), ...(view.projectId ? { projectId: view.projectId } : {}) };
}

export class SavedViewRepository {
    static async list(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, scope: SavedViewScopeFilter) {
        const where = readableWhere(ctx, v);
        if (scope !== undefined) (where.AND as Prisma.SavedViewWhereInput[]).push({ projectId: scope });
        return db.savedView.findMany({
            where,
            orderBy: [{ name: 'asc' }, { id: 'asc' }],
            take: SAVED_VIEW_LIST_CAP + 1,
            select: savedViewSelect,
        });
    }

    /** One view the caller may read, or null. */
    static async getReadable(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, id: string) {
        const where = readableWhere(ctx, v);
        where.id = id;
        return db.savedView.findFirst({ where, select: savedViewSelect });
    }

    static async create(
        db: PrismaTx,
        ctx: RequestContext,
        data: { name: string; visibility: SavedViewVisibility; projectId: string | null; layout: ViewLayout; configJson: Prisma.InputJsonValue },
    ) {
        const row = await db.savedView.create({ data: { tenantId: ctx.tenantId, createdByUserId: ctx.userId, ...data }, select: savedViewSelect });
        recordNotice(db, ctx.tenantId, savedViewNotice('upsert', row, row.visibility));
        return row;
    }

    static async update(
        db: PrismaTx,
        ctx: RequestContext,
        view: NoticedView,
        data: { name?: string; visibility?: SavedViewVisibility; layout?: ViewLayout; configJson?: Prisma.InputJsonValue },
    ) {
        const result = await db.savedView.updateMany({ where: { id: view.id, tenantId: ctx.tenantId }, data });
        if (result.count > 0) recordNotice(db, ctx.tenantId, savedViewNotice('upsert', view, data.visibility ?? view.visibility));
        return result.count;
    }

    static async delete(db: PrismaTx, ctx: RequestContext, view: NoticedView) {
        const result = await db.savedView.deleteMany({ where: { id: view.id, tenantId: ctx.tenantId } });
        if (result.count > 0) recordNotice(db, ctx.tenantId, savedViewNotice('delete', view, view.visibility));
        return result.count;
    }
}
