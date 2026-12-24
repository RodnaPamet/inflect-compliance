/**
 * Who a comment, a work item's description or a page's body mentions in the PM
 * module (Islestone module A12d, A26a; Islestone's `MentionRepository`, same
 * licensor). The rows are the authority a reader's text is shown by, written
 * only by `recordMentionsInTx` (`usecases/pm/mention.ts`) for a person's own
 * edit, and by `recordPageMentionsInTx` (`usecases/pm/page-mention.ts`) for the
 * person who typed a page's mention. Every query carries `tenantId`; the
 * caller has already checked that the item, or the page, is visible.
 */
import type { PrismaTx } from '@/lib/db-context';
import { MAX_MENTIONS_PER_TEXT } from '@/lib/pm/mention-token';
import type { RequestContext } from '@/app-layer/types';

/** One source: a comment, or the item's description (`commentId` null). */
export interface MentionSourceRef {
    workItemId: string;
    commentId: string | null;
}

/**
 * A bound on one source's rows. A text records at most
 * `MAX_MENTIONS_PER_TEXT` people and an edit removes those it dropped, so a
 * source holds that many; the rest is room for a cap that changed.
 */
const SOURCE_TAKE = MAX_MENTIONS_PER_TEXT * 5;

/** A page body's rows are read at most this many (the projection's own bound on people). */
const MAX_PAGE_MENTIONS = 500;

export class MentionRepository {
    /** The people one source mentions. */
    static async listForSource(db: PrismaTx, ctx: RequestContext, source: MentionSourceRef): Promise<Set<string>> {
        const rows = await db.mention.findMany({
            where: { tenantId: ctx.tenantId, workItemId: source.workItemId, commentId: source.commentId },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: SOURCE_TAKE,
            select: { mentionedUserId: true },
        });
        return new Set(rows.map((r) => r.mentionedUserId));
    }

    /** The people each comment of a page mentions, in one read. */
    static async listForComments(db: PrismaTx, ctx: RequestContext, commentIds: readonly string[]): Promise<Map<string, string[]>> {
        const out = new Map<string, string[]>();
        if (commentIds.length === 0) return out;
        const rows = await db.mention.findMany({
            where: { tenantId: ctx.tenantId, commentId: { in: [...commentIds] } },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: commentIds.length * SOURCE_TAKE,
            select: { commentId: true, mentionedUserId: true },
        });
        for (const r of rows) {
            if (r.commentId) out.set(r.commentId, [...(out.get(r.commentId) ?? []), r.mentionedUserId]);
        }
        return out;
    }

    /** Record people for one source; a row already there is kept as it is. */
    static async add(db: PrismaTx, ctx: RequestContext, source: MentionSourceRef, userIds: readonly string[]) {
        if (userIds.length === 0) return { count: 0 };
        return db.mention.createMany({
            data: userIds.map((mentionedUserId) => ({
                tenantId: ctx.tenantId,
                workItemId: source.workItemId,
                commentId: source.commentId,
                mentionedUserId,
                mentionedById: ctx.userId,
            })),
            skipDuplicates: true,
        });
    }

    /** Remove people from one source: their mention left the text. */
    static async remove(db: PrismaTx, ctx: RequestContext, source: MentionSourceRef, userIds: readonly string[]) {
        if (userIds.length === 0) return { count: 0 };
        return db.mention.deleteMany({
            where: { tenantId: ctx.tenantId, workItemId: source.workItemId, commentId: source.commentId, mentionedUserId: { in: [...userIds] } },
        });
    }

    /** A deleted comment mentions nobody; its text stays until the item's purge. */
    static async removeForComment(db: PrismaTx, ctx: RequestContext, workItemId: string, commentId: string) {
        return db.mention.deleteMany({ where: { tenantId: ctx.tenantId, workItemId, commentId } });
    }

    // ─── A page's body (A26a, its decision 354): `pageId` set, `commentId` null ───

    /** The people a page's body mentions. */
    static async listForPage(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, pageId: string): Promise<Set<string>> {
        const rows = await db.mention.findMany({
            where: { tenantId: ctx.tenantId, pageId, commentId: null },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: MAX_PAGE_MENTIONS,
            select: { mentionedUserId: true },
        });
        return new Set(rows.map((r) => r.mentionedUserId));
    }

    /** Record people for a page's body, or for one comment on it (A26b), as `ctx`'s person; a row already there is kept as it is. */
    static async addForPage(db: PrismaTx, ctx: RequestContext, pageId: string, userIds: readonly string[], commentId: string | null = null) {
        if (userIds.length === 0) return { count: 0 };
        return db.mention.createMany({
            data: userIds.map((mentionedUserId) => ({ tenantId: ctx.tenantId, pageId, commentId, mentionedUserId, mentionedById: ctx.userId })),
            skipDuplicates: true,
        });
    }

    /** Remove people from a page's body: their mention left the page. */
    static async removeForPage(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, pageId: string, userIds: readonly string[]) {
        if (userIds.length === 0) return { count: 0 };
        return db.mention.deleteMany({ where: { tenantId: ctx.tenantId, pageId, commentId: null, mentionedUserId: { in: [...userIds] } } });
    }

    /** Remove the named people from comments on a page (A26b), or everybody: a deleted comment mentions nobody. */
    static async removeForPageComments(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, pageId: string, commentIds: readonly string[], userIds?: readonly string[]) {
        if (commentIds.length === 0) return { count: 0 };
        return db.mention.deleteMany({
            where: { tenantId: ctx.tenantId, pageId, commentId: { in: [...commentIds] }, ...(userIds ? { mentionedUserId: { in: [...userIds] } } : {}) },
        });
    }
}
