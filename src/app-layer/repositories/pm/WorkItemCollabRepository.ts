/**
 * Comments, watchers and links on the PM module's work items (Islestone module
 * A2c; Islestone's `CommentRepository`, `WorkItemWatcherRepository` and
 * `WorkItemLinkRepository`, same licensor). Every query carries `tenantId`;
 * every write records the item's part notice. A comment's body is encrypted
 * by the manifest (`PmComment`), its document beside its projection.
 */
import type { Prisma } from '@prisma/client';

import type { PrismaTx } from '@/lib/db-context';
import { recordNotice } from '@/lib/pm/live/collector';
import { buildKeysetWhere, keysetOrderBy, type CursorPayload, type KeysetOrder } from '@/lib/pm/pagination';
import type { RequestContext } from '@/app-layer/types';

import { markKnowledge } from './knowledge-marks';
import { itemPartNotices } from './work-item-notices';

/** Watchers and links listed on an item's detail. */
export const DETAIL_COLLAB_TAKE = 50;

/** Watchers of one item a bell reaches (Islestone's bound). */
const WATCHERS_RUNG_PER_ITEM = 200;

export const COMMENT_ORDER: KeysetOrder = { column: 'createdAt', direction: 'desc', kind: 'date' };

const commentSelect = { id: true, workItemId: true, authorUserId: true, body: true, bodyJson: true, editedAt: true, createdAt: true } as const;

export class CommentRepository {
    /** A page of an item's live comments, newest first (the caller checks the item). */
    static async list(db: PrismaTx, ctx: RequestContext, workItemId: string, page: { limit: number; cursor?: CursorPayload }) {
        return db.pmComment.findMany({
            where: {
                tenantId: ctx.tenantId,
                workItemId,
                deletedAt: null,
                ...(page.cursor ? (buildKeysetWhere(COMMENT_ORDER, page.cursor) as Prisma.PmCommentWhereInput) : {}),
            },
            orderBy: keysetOrderBy(COMMENT_ORDER) as Prisma.PmCommentOrderByWithRelationInput[],
            take: page.limit + 1,
            select: commentSelect,
        });
    }

    static async get(db: PrismaTx, ctx: RequestContext, workItemId: string, id: string) {
        return db.pmComment.findFirst({
            where: { id, workItemId, tenantId: ctx.tenantId, deletedAt: null },
            select: { id: true, workItemId: true, authorUserId: true, createdAt: true },
        });
    }

    /** Which of these comments of an item are not deleted (the words an agent was given in one, 6.3d). */
    static async liveIds(db: PrismaTx, ctx: RequestContext, workItemId: string, ids: readonly string[]): Promise<ReadonlySet<string>> {
        if (ids.length === 0) return new Set();
        const rows = await db.pmComment.findMany({ where: { id: { in: [...ids] }, workItemId, tenantId: ctx.tenantId, deletedAt: null }, take: ids.length, select: { id: true } });
        return new Set(rows.map((r) => r.id));
    }

    /** One live comment with its text: the item's marked answer, pinned on the detail (A10c). */
    static async getWithBody(db: PrismaTx, ctx: RequestContext, workItemId: string, id: string) {
        return db.pmComment.findFirst({ where: { id, workItemId, tenantId: ctx.tenantId, deletedAt: null }, select: commentSelect });
    }

    /**
     * A new comment by the caller: its item-text document and its projection,
     * together. An import's names its author and the source's time (A39a).
     */
    static async create(db: PrismaTx, ctx: RequestContext, workItemId: string, text: { body: string; bodyJson: string }, imported?: { authorUserId: string; createdAt?: Date }) {
        const row = await db.pmComment.create({
            data: {
                tenantId: ctx.tenantId,
                workItemId,
                authorUserId: imported?.authorUserId ?? ctx.userId,
                body: text.body,
                bodyJson: text.bodyJson,
                ...(imported?.createdAt ? { createdAt: imported.createdAt } : {}),
            },
            select: commentSelect,
        });
        recordNotice(db, ctx.tenantId, ...itemPartNotices('comments', [workItemId]));
        markKnowledge(db, ctx, { sources: [{ workItemId, commentId: row.id }] });
        return row;
    }

    static async edit(db: PrismaTx, ctx: RequestContext, workItemId: string, id: string, text: { body: string; bodyJson: string }) {
        const result = await db.pmComment.updateMany({
            where: { id, workItemId, tenantId: ctx.tenantId, deletedAt: null },
            data: { body: text.body, bodyJson: text.bodyJson, editedAt: new Date() },
        });
        if (result.count > 0) {
            recordNotice(db, ctx.tenantId, ...itemPartNotices('comments', [workItemId]));
            markKnowledge(db, ctx, { sources: [{ workItemId, commentId: id }] });
        }
        return result;
    }

    /** Soft: the text stays until the item's purge. */
    static async softDelete(db: PrismaTx, ctx: RequestContext, workItemId: string, id: string) {
        const result = await db.pmComment.updateMany({ where: { id, workItemId, tenantId: ctx.tenantId, deletedAt: null }, data: { deletedAt: new Date() } });
        if (result.count > 0) {
            recordNotice(db, ctx.tenantId, ...itemPartNotices('comments', [workItemId]));
            markKnowledge(db, ctx, { sources: [{ workItemId, commentId: id }] });
        }
        return result;
    }
}

export class WorkItemWatcherRepository {
    static async list(db: PrismaTx, ctx: RequestContext, workItemId: string) {
        return db.workItemWatcher.findMany({
            where: { tenantId: ctx.tenantId, workItemId },
            orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }],
            take: DETAIL_COLLAB_TAKE,
            select: { userId: true, createdAt: true },
        });
    }

    /** The watchers of several items, for the bells of one write (A12b); the caller checks each person. */
    static async listByWorkItemIds(db: PrismaTx, ctx: RequestContext, workItemIds: readonly string[]) {
        if (workItemIds.length === 0) return [];
        return db.workItemWatcher.findMany({
            where: { tenantId: ctx.tenantId, workItemId: { in: [...workItemIds] } },
            take: workItemIds.length * WATCHERS_RUNG_PER_ITEM,
            select: { workItemId: true, userId: true },
        });
    }

    static async add(db: PrismaTx, ctx: RequestContext, workItemId: string, userId: string) {
        const result = await db.workItemWatcher.createMany({ data: [{ tenantId: ctx.tenantId, workItemId, userId }], skipDuplicates: true });
        if (result.count > 0) recordNotice(db, ctx.tenantId, ...itemPartNotices('watchers', [workItemId]));
        return result;
    }

    /** Several people watch the item from now on (A12d: whom a text newly mentions). Answers those who did not before. */
    static async addMany(db: PrismaTx, ctx: RequestContext, workItemId: string, userIds: readonly string[]): Promise<string[]> {
        const ids = [...new Set(userIds)];
        if (ids.length === 0) return [];
        const already = await db.workItemWatcher.findMany({
            where: { tenantId: ctx.tenantId, workItemId, userId: { in: ids } },
            take: ids.length,
            select: { userId: true },
        });
        const watching = new Set(already.map((w) => w.userId));
        const added = ids.filter((id) => !watching.has(id));
        if (added.length > 0) {
            await db.workItemWatcher.createMany({ data: added.map((userId) => ({ tenantId: ctx.tenantId, workItemId, userId })), skipDuplicates: true });
            recordNotice(db, ctx.tenantId, ...itemPartNotices('watchers', [workItemId]));
        }
        return added;
    }

    static async remove(db: PrismaTx, ctx: RequestContext, workItemId: string, userId: string) {
        const result = await db.workItemWatcher.deleteMany({ where: { tenantId: ctx.tenantId, workItemId, userId } });
        if (result.count > 0) recordNotice(db, ctx.tenantId, ...itemPartNotices('watchers', [workItemId]));
        return result;
    }

    /** Several people watch several items no longer (8.4d: they do not see them any more). How many rows went. */
    static async removeMany(db: PrismaTx, ctx: RequestContext, workItemIds: readonly string[], userIds: readonly string[]): Promise<number> {
        const { count } = await db.workItemWatcher.deleteMany({ where: { tenantId: ctx.tenantId, workItemId: { in: [...workItemIds] }, userId: { in: [...userIds] } } });
        if (count > 0) recordNotice(db, ctx.tenantId, ...itemPartNotices('watchers', workItemIds));
        return count;
    }
}

const linkSelect = { id: true, type: true, location: true, title: true, createdByUserId: true, createdAt: true } as const;

export class WorkItemLinkRepository {
    static async listByWorkItem(db: PrismaTx, ctx: RequestContext, workItemId: string) {
        return db.workItemLink.findMany({
            where: { tenantId: ctx.tenantId, workItemId },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: DETAIL_COLLAB_TAKE,
            select: linkSelect,
        });
    }

    /** The item's link to a page, if it has one (A26a). */
    static async pageLink(db: PrismaTx, ctx: RequestContext, workItemId: string, pageId: string) {
        return db.workItemLink.findFirst({ where: { tenantId: ctx.tenantId, workItemId, type: 'PAGE', location: pageId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: linkSelect });
    }

    static async link(db: PrismaTx, ctx: RequestContext, workItemId: string, data: { type: string; location: string; title: string | null }) {
        const row = await db.workItemLink.create({ data: { tenantId: ctx.tenantId, workItemId, createdByUserId: ctx.userId, ...data }, select: linkSelect });
        recordNotice(db, ctx.tenantId, ...itemPartNotices('links', [workItemId]));
        return row;
    }

    /** Delete a link scoped to the item that owns it. */
    static async unlink(db: PrismaTx, ctx: RequestContext, workItemId: string, linkId: string) {
        const link = await db.workItemLink.findFirst({ where: { id: linkId, workItemId, tenantId: ctx.tenantId }, select: { id: true, type: true } });
        if (!link) return null;
        const result = await db.workItemLink.deleteMany({ where: { id: linkId, workItemId, tenantId: ctx.tenantId } });
        if (result.count > 0) recordNotice(db, ctx.tenantId, ...itemPartNotices('links', [workItemId]));
        return link;
    }
}
