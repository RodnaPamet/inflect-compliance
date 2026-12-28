/**
 * The PM module's labels (Islestone module A2; Islestone's
 * `LabelRepository.ts`, same licensor; a label on an item, A2b).
 *
 * The "being deleted" mark (`deletionStartedAt`) follows Kaneo's label
 * deletion lock (pattern only, as Islestone recorded).
 */
import type { Prisma } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';
import { recordNotice } from '@/lib/pm/live/collector';
import type { RequestContext } from '@/app-layer/types';
import { itemPartNotices } from './work-item-notices';

export const LABEL_LIST_TAKE = 500;
/** Detach rows per statement when a label is deleted. */
export const LABEL_DETACH_BATCH = 500;

const labelSelect = {
    id: true,
    teamId: true,
    name: true,
    color: true,
    sortKey: true,
    deletionStartedAt: true,
} satisfies Prisma.LabelSelect;

export class LabelRepository {
    static async list(db: PrismaTx, ctx: RequestContext, opts: { teamId?: string } = {}) {
        return db.label.findMany({
            where: {
                tenantId: ctx.tenantId,
                deletionStartedAt: null,
                ...(opts.teamId ? { OR: [{ teamId: null }, { teamId: opts.teamId }] } : {}),
            },
            orderBy: [{ sortKey: 'asc' }, { id: 'asc' }],
            take: LABEL_LIST_TAKE,
            select: labelSelect,
        });
    }

    /** The labels on the live items of these projects (8.4f: what a guest is told of the workspace's labels). */
    static async idsInUse(db: PrismaTx, ctx: RequestContext, projectIds: readonly string[]): Promise<ReadonlySet<string>> {
        if (projectIds.length === 0) return new Set();
        const rows = await db.label.findMany({
            where: { tenantId: ctx.tenantId, workItems: { some: { workItem: { projectId: { in: [...projectIds] }, deletedAt: null } } } },
            take: LABEL_LIST_TAKE,
            select: { id: true },
        });
        return new Set(rows.map((r) => r.id));
    }

    static async getById(db: PrismaTx, ctx: RequestContext, id: string) {
        return db.label.findFirst({ where: { id, tenantId: ctx.tenantId }, select: labelSelect });
    }

    static async getMany(db: PrismaTx, ctx: RequestContext, ids: readonly string[]) {
        if (ids.length === 0) return [];
        return db.label.findMany({ where: { tenantId: ctx.tenantId, id: { in: [...ids] } }, take: ids.length, select: labelSelect });
    }

    static async nameTaken(db: PrismaTx, ctx: RequestContext, teamId: string | null, name: string, exceptId?: string) {
        const row = await db.label.findFirst({
            where: { tenantId: ctx.tenantId, teamId, name, ...(exceptId ? { id: { not: exceptId } } : {}) },
            select: { id: true },
        });
        return row !== null;
    }

    static async lastSortKey(db: PrismaTx, ctx: RequestContext): Promise<string | null> {
        const last = await db.label.findFirst({
            where: { tenantId: ctx.tenantId },
            orderBy: [{ sortKey: 'desc' }, { id: 'desc' }],
            select: { sortKey: true },
        });
        return last?.sortKey ?? null;
    }

    static async create(db: PrismaTx, ctx: RequestContext, data: { teamId: string | null; name: string; color?: string | null; sortKey: string }) {
        return db.label.create({ data: { tenantId: ctx.tenantId, ...data }, select: labelSelect });
    }

    static async update(db: PrismaTx, ctx: RequestContext, id: string, data: { name?: string; color?: string | null; sortKey?: string }) {
        return db.label.updateMany({ where: { id, tenantId: ctx.tenantId, deletionStartedAt: null }, data });
    }

    static async markDeleting(db: PrismaTx, ctx: RequestContext, id: string) {
        return db.label.updateMany({
            where: { id, tenantId: ctx.tenantId, deletionStartedAt: null },
            data: { deletionStartedAt: new Date() },
        });
    }

    /** One batch of the items a label is on, ascending, so a drain locks rows in id order. */
    static async attachedItemIds(db: PrismaTx, ctx: RequestContext, labelId: string): Promise<string[]> {
        const rows = await db.workItemLabel.findMany({
            where: { tenantId: ctx.tenantId, labelId },
            orderBy: { workItemId: 'asc' },
            take: LABEL_DETACH_BATCH,
            select: { workItemId: true },
        });
        return rows.map((r) => r.workItemId);
    }

    static async detachFrom(db: PrismaTx, ctx: RequestContext, labelId: string, workItemIds: readonly string[]) {
        const result = await db.workItemLabel.deleteMany({ where: { tenantId: ctx.tenantId, labelId, workItemId: { in: [...workItemIds] } } });
        if (result.count > 0) recordNotice(db, ctx.tenantId, ...itemPartNotices('labels', workItemIds));
        return result;
    }

    /** Attach labels to an item (a create's labels; A2b2 adds and removes them on an item). */
    static async attach(db: PrismaTx, ctx: RequestContext, workItemId: string, labelIds: readonly string[]) {
        if (labelIds.length === 0) return { count: 0 };
        const result = await db.workItemLabel.createMany({
            data: labelIds.map((labelId) => ({ tenantId: ctx.tenantId, workItemId, labelId })),
            skipDuplicates: true,
        });
        if (result.count > 0) recordNotice(db, ctx.tenantId, ...itemPartNotices('labels', [workItemId]));
        return result;
    }

    /** An item's labels (at most a request's 50, so no page). */
    static async listForItem(db: PrismaTx, ctx: RequestContext, workItemId: string) {
        return db.workItemLabel.findMany({
            where: { tenantId: ctx.tenantId, workItemId },
            orderBy: { labelId: 'asc' },
            take: 200,
            select: { labelId: true, label: { select: { id: true, name: true, color: true, teamId: true } } },
        });
    }

    static async detach(db: PrismaTx, ctx: RequestContext, workItemId: string, labelIds: readonly string[]) {
        if (labelIds.length === 0) return { count: 0 };
        const result = await db.workItemLabel.deleteMany({ where: { tenantId: ctx.tenantId, workItemId, labelId: { in: [...labelIds] } } });
        if (result.count > 0) recordNotice(db, ctx.tenantId, ...itemPartNotices('labels', [workItemId]));
        return result;
    }

    /** Take another team's labels off moved items (a move across teams keeps workspace labels). */
    static async detachTeamLabels(db: PrismaTx, ctx: RequestContext, workItemIds: readonly string[], teamId: string) {
        const result = await db.workItemLabel.deleteMany({
            where: { tenantId: ctx.tenantId, workItemId: { in: [...workItemIds] }, label: { teamId } },
        });
        if (result.count > 0) recordNotice(db, ctx.tenantId, ...itemPartNotices('labels', workItemIds));
        return result;
    }

    static async delete(db: PrismaTx, ctx: RequestContext, id: string) {
        return db.label.deleteMany({ where: { id, tenantId: ctx.tenantId } });
    }
}
