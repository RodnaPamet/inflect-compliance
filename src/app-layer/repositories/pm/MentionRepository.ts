/**
 * Who a comment, or a work item's description, mentions in the PM module
 * (Islestone module A12d; Islestone's `MentionRepository`, same licensor, its
 * page sources left for A24 and A25). The rows are the authority a reader's
 * text is shown by, written only by `recordMentionsInTx`
 * (`usecases/pm/mention.ts`) for a person's own edit. Every query carries
 * `tenantId`; the caller has already checked that the item is visible.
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
}
