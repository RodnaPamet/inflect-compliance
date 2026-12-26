/**
 * The PM module's `KnowledgeSource` rows (Islestone module 6.5b1): which of its
 * texts the knowledge index has as they are now, and which are due. The only
 * module that writes the table.
 *
 * A change to a text marks its source due in the transaction that makes the
 * change (`markDue`), so a mark is neither lost with a queue nor made for a
 * change that rolled back. A run takes what is due (`listDue`), indexes it, and
 * says what the index has now (`settle`), which holds only for the text the run
 * read: `changes` moved meanwhile, and the source stays due.
 */
import { Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { KNOWLEDGE_DUE_AFTER_MS, KNOWLEDGE_REVISION } from '@/lib/pm/search/knowledge';

type Ctx = Pick<RequestContext, 'tenantId'>;

/** One source: an item's or a page's own text (`commentId` null), or a comment on it. */
export type KnowledgeSourceRef =
    | { readonly workItemId: string; readonly pageId?: null; readonly commentId: string | null }
    | { readonly workItemId?: null; readonly pageId: string; readonly commentId: string | null };

/** A due source, with the count of changes its reader has to hand back to {@link KnowledgeSourceRepository.settle}. */
export interface DueKnowledgeSource {
    id: string;
    workItemId: string | null;
    pageId: string | null;
    commentId: string | null;
    changes: number;
}

/** The most sources one read of what is due returns. */
export const DUE_SOURCES_MAX = 500;

export class KnowledgeSourceRepository {
    /**
     * These sources changed: each is due {@link KNOWLEDGE_DUE_AFTER_MS} after
     * the change that made it due. A change while it waits does not push it
     * back, or a page somebody types on all day would never be indexed; one
     * already overdue becomes due now, and so the newest of them.
     *
     * One statement however many, in key order, so two transactions that mark
     * the same sources queue instead of deadlocking.
     */
    static async markDue(db: PrismaTx, ctx: Ctx, sources: readonly KnowledgeSourceRef[], now: Date = new Date()): Promise<void> {
        if (sources.length === 0) return;
        const dueAt = new Date(now.getTime() + KNOWLEDGE_DUE_AFTER_MS);
        await db.$executeRaw(Prisma.sql`
            INSERT INTO pm."KnowledgeSource" AS kept ("id", "tenantId", "workItemId", "pageId", "commentId", "dueAt")
            SELECT gen_random_uuid()::text, ${ctx.tenantId}, t."workItemId", t."pageId", t."commentId", ${dueAt}
              FROM (SELECT DISTINCT * FROM unnest(
                       ${sources.map((s) => s.workItemId ?? null)}::text[],
                       ${sources.map((s) => s.pageId ?? null)}::text[],
                       ${sources.map((s) => s.commentId)}::text[]) AS u("workItemId", "pageId", "commentId")) t
             ORDER BY t."workItemId", t."pageId", t."commentId"
            ON CONFLICT ("tenantId", "workItemId", "pageId", "commentId")
            DO UPDATE SET "changes" = kept."changes" + 1,
                          "dueAt" = CASE WHEN kept."dueAt" IS NULL THEN EXCLUDED."dueAt" ELSE GREATEST(kept."dueAt", ${now}) END`);
    }

    /** What is due now, newest first: what somebody just wrote is what they look for next. At most {@link DUE_SOURCES_MAX}. */
    static async listDue(db: PrismaTx, ctx: Ctx, opts: { take: number; now?: Date }): Promise<DueKnowledgeSource[]> {
        return db.knowledgeSource.findMany({
            where: { tenantId: ctx.tenantId, dueAt: { lte: opts.now ?? new Date() } },
            orderBy: [{ dueAt: 'desc' }, { id: 'asc' }],
            take: Math.min(Math.max(1, Math.trunc(opts.take)), DUE_SOURCES_MAX),
            select: { id: true, workItemId: true, pageId: true, commentId: true, changes: true },
        });
    }

    /**
     * The index has these sources as they were when `listDue` read them, built
     * as this code builds them ({@link KNOWLEDGE_REVISION}). One that changed
     * since stays due. Answers how many are no longer due.
     */
    static async settle(db: PrismaTx, ctx: Ctx, read: ReadonlyArray<Pick<DueKnowledgeSource, 'id' | 'changes'>>, now: Date = new Date()): Promise<number> {
        if (read.length === 0) return 0;
        return db.$executeRaw(Prisma.sql`
            UPDATE pm."KnowledgeSource" s
               SET "dueAt" = NULL, "indexedAt" = ${now}, "revision" = ${KNOWLEDGE_REVISION}
              FROM unnest(${read.map((r) => r.id)}::text[], ${read.map((r) => r.changes)}::int[]) AS t("id", "changes")
             WHERE s."tenantId" = ${ctx.tenantId} AND s."id" = t."id" AND s."changes" = t."changes"`);
    }
}
