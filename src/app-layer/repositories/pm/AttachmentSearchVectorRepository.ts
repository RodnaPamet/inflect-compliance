/**
 * The PM module's `AttachmentSearchVector` rows (Islestone module A32g; the
 * attachment half of Islestone's `SearchVectorRepository.ts`, sub-phases 4.4b and
 * 4.4c, same licensor; its owner decision 452): the full-text vectors of listed
 * attachments' names, on an item, a page or a comment of either.
 *
 * THE ONE SEAM, as `SearchVectorRepository` is for an item's text: the only module
 * that issues SQL against the table
 * (`tests/guards/pm-attachment-search-vector-write-seam.test.ts`). A name's
 * vector is written where the file is attached and removed where it is taken away,
 * in the same transaction; the `pm-search-index-rebuild` job uses the same method.
 * The name crosses to PostgreSQL only as a bind parameter of
 * `to_tsvector('pm.pm_bg_en', $1)` and is never logged.
 *
 * **Never a check result's evidence, nor a checklist record's PDF** (its decision
 * 477): {@link placeOfName} answers null for both, and the table has no column for
 * either.
 *
 * The matches are the SECURITY DEFINER functions `"pm"."search_attachment_names"`
 * and `"pm"."search_page_attachment_names"` (migration
 * `20270131110000_pm_attachment_search`): they read the workspace from
 * `app.tenant_id` and the held modules from `app.held_modules`, filter the
 * attachment's, its item's or page's and its comment's `deletedAt` and the caller's
 * visibility in their own `WHERE`, and return ids and ranks only. This module is
 * their only caller.
 */
import { randomUUID } from 'node:crypto';

import { Prisma } from '@prisma/client';

import { projectVisibilityArgs, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { internal } from '@/lib/errors/types';
import { fileNameSearchText, SEARCH_VECTOR_REVISION } from '@/lib/pm/search/configuration';

import { REBUILD_PAGE_SIZE, SEARCH_MATCH_CAP, SEED_BULK_MAX, type RebuildPage } from './SearchVectorRepository';

type Ctx = Pick<RequestContext, 'tenantId'>;

/** Where a listed attachment is: its item or its page, one of the two, and the comment for a comment's file. */
export interface AttachmentNamePlace {
    workItemId: string | null;
    pageId: string | null;
    commentId: string | null;
}

/** One item or page matched through an attachment's name: its best attachment. */
export interface AttachmentNameMatch {
    attachmentId: string;
    /** The item (`matchItems`) or the page (`matchPages`). */
    ownerId: string;
    rank: number;
}

/** The matches of one read, and whether the candidate bound cut them (Islestone's decision 250). */
export interface AttachmentNameMatches {
    matches: AttachmentNameMatch[];
    bounded: boolean;
}

/** The place an attachment's name is indexed under, or null for one that is never searched. */
export function placeOfName(at: { workItemId?: string | null; pageId?: string | null; commentId?: string | null }): AttachmentNamePlace | null {
    const place = { workItemId: at.workItemId ?? null, pageId: at.pageId ?? null, commentId: at.commentId ?? null };
    return (place.workItemId === null) === (place.pageId === null) ? null : place;
}

function matchesOf(rows: ReadonlyArray<{ attachmentId: string; ownerId: string; rank: number | string; bounded: boolean | null }>): AttachmentNameMatches {
    return {
        matches: rows.map((r) => ({ attachmentId: r.attachmentId, ownerId: r.ownerId, rank: Number(r.rank) })),
        bounded: rows.some((r) => r.bounded === true),
    };
}

const capOf = (cap: number) => Math.min(Math.max(1, Math.floor(cap)), SEARCH_MATCH_CAP);

export class AttachmentSearchVectorRepository {
    /**
     * Write (or replace) one attachment's name vector, in the caller's
     * transaction; a name with no word in it removes it. `keepTime`: the rebuild
     * re-vectorises names nobody changed and keeps the row's `updatedAt`.
     */
    static async replaceForAttachment(db: PrismaTx, ctx: Ctx, attachmentId: string, place: AttachmentNamePlace, fileName: string, opts: { keepTime?: boolean } = {}): Promise<void> {
        const text = fileNameSearchText(fileName);
        if (!text) {
            await AttachmentSearchVectorRepository.removeForAttachments(db, ctx, [attachmentId]);
            return;
        }
        const time = opts.keepTime ? Prisma.sql`kept."updatedAt"` : Prisma.sql`EXCLUDED."updatedAt"`;
        await db.$executeRaw(Prisma.sql`
            INSERT INTO "pm"."AttachmentSearchVector" AS kept ("id", "tenantId", "attachmentId", "workItemId", "pageId", "commentId", "lexemes", "configName", "revision", "updatedAt")
            VALUES (${randomUUID()}, ${ctx.tenantId}, ${attachmentId}, ${place.workItemId}, ${place.pageId}, ${place.commentId},
                    to_tsvector('pm.pm_bg_en', ${text}), 'pm.pm_bg_en', ${SEARCH_VECTOR_REVISION}, now())
            ON CONFLICT ("attachmentId", "tenantId")
            DO UPDATE SET "lexemes" = EXCLUDED."lexemes", "configName" = EXCLUDED."configName",
                          "revision" = EXCLUDED."revision", "updatedAt" = ${time}`);
    }

    /** Remove the vectors of removed attachments, in the removal's transaction. */
    static async removeForAttachments(db: PrismaTx, ctx: Ctx, attachmentIds: readonly string[]): Promise<void> {
        if (attachmentIds.length === 0) return;
        await db.$executeRaw(Prisma.sql`
            DELETE FROM "pm"."AttachmentSearchVector"
             WHERE "tenantId" = ${ctx.tenantId} AND "attachmentId" = ANY (${[...attachmentIds]}::text[])`);
    }

    /** Remove the vectors of the files of deleted comments, of an item or of a page, in the delete's transaction. */
    static async removeForComments(db: PrismaTx, ctx: Ctx, on: { workItemId: string } | { pageId: string }, commentIds: readonly string[]): Promise<void> {
        if (commentIds.length === 0) return;
        const owner = 'pageId' in on ? Prisma.sql`"pageId" = ${on.pageId}` : Prisma.sql`"workItemId" = ${on.workItemId}`;
        await db.$executeRaw(Prisma.sql`
            DELETE FROM "pm"."AttachmentSearchVector"
             WHERE "tenantId" = ${ctx.tenantId} AND ${owner} AND "commentId" = ANY (${[...commentIds]}::text[])`);
    }

    /**
     * The scale seeder's bulk path (as `SearchVectorRepository.insertBulkForSeed`):
     * the vectors of many NEW attachments in one statement, through the same
     * `fileNameSearchText` and configuration. Inserts only, at most
     * {@link SEED_BULK_MAX} of them; its one caller is `scripts/pm-seed-scale/`.
     */
    static async insertBulkForSeed(db: PrismaTx, ctx: Ctx, sources: ReadonlyArray<AttachmentNamePlace & { attachmentId: string; fileName: string }>): Promise<number> {
        if (sources.length > SEED_BULK_MAX) throw internal(`insertBulkForSeed takes at most ${SEED_BULK_MAX} sources`);
        const rows = sources.map((s) => ({ ...s, id: randomUUID(), text: fileNameSearchText(s.fileName) })).filter((s) => s.text !== '');
        if (rows.length === 0) return 0;
        const column = <K extends keyof (typeof rows)[number]>(key: K) => rows.map((r) => r[key]);
        return db.$executeRaw(Prisma.sql`
            INSERT INTO "pm"."AttachmentSearchVector" ("id", "tenantId", "attachmentId", "workItemId", "pageId", "commentId", "lexemes", "configName", "revision", "updatedAt")
            SELECT t."id", ${ctx.tenantId}, t."attachmentId", t."workItemId", t."pageId", t."commentId",
                   to_tsvector('pm.pm_bg_en', t."text"), 'pm.pm_bg_en', ${SEARCH_VECTOR_REVISION}, now()
              FROM unnest(${column('id')}::text[], ${column('attachmentId')}::text[], ${column('workItemId')}::text[], ${column('pageId')}::text[], ${column('commentId')}::text[], ${column('text')}::text[])
                   AS t("id", "attachmentId", "workItemId", "pageId", "commentId", "text")`);
    }

    /**
     * The live, visible items one of whose listed attachments, or a live comment's,
     * is named by the query, best first, each once with its best attachment; at most
     * `cap` (at most {@link SEARCH_MATCH_CAP}). Only the 2,000 most recently attached
     * matches are ranked; `bounded` says when there were more. The workspace is the
     * transaction's `app.tenant_id`, read by the function; `ctx` names nothing to it.
     */
    static async matchItems(db: PrismaTx, _ctx: Ctx, v: ProjectVisibility, query: string, cap: number): Promise<AttachmentNameMatches> {
        return matchesOf(
            await db.$queryRaw<Array<{ attachmentId: string; ownerId: string; rank: number; bounded: boolean }>>(Prisma.sql`
                SELECT m."attachmentId", m."workItemId" AS "ownerId", m."rank", m."bounded"
                  FROM "pm"."search_attachment_names"(${query}::text, ${projectVisibilityArgs(v)}, ${capOf(cap)}::integer) m`),
        );
    }

    /** As {@link matchItems}, for pages: a workspace page, or one of a live, unarchived, visible project. */
    static async matchPages(db: PrismaTx, _ctx: Ctx, v: ProjectVisibility, query: string, cap: number): Promise<AttachmentNameMatches> {
        return matchesOf(
            await db.$queryRaw<Array<{ attachmentId: string; ownerId: string; rank: number; bounded: boolean }>>(Prisma.sql`
                SELECT m."attachmentId", m."pageId" AS "ownerId", m."rank", m."bounded"
                  FROM "pm"."search_page_attachment_names"(${query}::text, ${projectVisibilityArgs(v)}, ${capOf(cap)}::integer) m`),
        );
    }

    /** The decrypted names of matched or walked attachments, still live and listed, with their places. At most {@link REBUILD_PAGE_SIZE}. */
    static async names(db: PrismaTx, ctx: Ctx, attachmentIds: readonly string[]): Promise<Array<{ id: string; place: AttachmentNamePlace; fileName: string }>> {
        if (attachmentIds.length === 0) return [];
        const rows = await db.attachment.findMany({
            where: { tenantId: ctx.tenantId, id: { in: [...attachmentIds] }, deletedAt: null, placement: 'LISTED' },
            take: REBUILD_PAGE_SIZE,
            select: { id: true, workItemId: true, pageId: true, commentId: true, storedFile: { select: { fileName: true } } },
        });
        return rows.flatMap((r) => {
            const place = placeOfName(r);
            return place ? [{ id: r.id, place, fileName: r.storedFile.fileName }] : [];
        });
    }

    // ── The rebuild (pm-search-index-rebuild) ───────────────────────────

    /**
     * One page of the rebuild's walk over the listed attachments of items, pages and
     * their comments (issue #79's shape, as `SearchVectorRepository.staleCommentPage`):
     * the next {@link REBUILD_PAGE_SIZE} live ones after `afterId` in id order, and of
     * those the ones whose vector is missing or stale, each probed by a scalar
     * subquery on its own key. Whatever the state of their parents: a restore needs
     * no rebuild.
     */
    static async stalePage(db: PrismaTx, ctx: Ctx, afterId: string | null, opts: { force: boolean }): Promise<RebuildPage> {
        const after = afterId === null ? Prisma.empty : Prisma.sql`AND a."id" > ${afterId}`;
        const rows = await db.$queryRaw<Array<{ id: string; stale: boolean }>>(Prisma.sql`
            SELECT page."id",
                   (${opts.force} OR NOT COALESCE((
                        SELECT v."revision" >= ${SEARCH_VECTOR_REVISION} AND v."configName" = 'pm.pm_bg_en'
                          FROM "pm"."AttachmentSearchVector" v
                         WHERE v."tenantId" = ${ctx.tenantId}
                           AND v."attachmentId" = page."id"), false)) AS "stale"
              FROM (
                SELECT a."id"
                  FROM "pm"."Attachment" a
                 WHERE a."tenantId" = ${ctx.tenantId}
                   AND a."deletedAt" IS NULL
                   AND a."placement" = 'LISTED'
                   AND (a."workItemId" IS NOT NULL OR a."pageId" IS NOT NULL)
                   ${after}
                 ORDER BY a."id" ASC
                 LIMIT ${REBUILD_PAGE_SIZE}
              ) page
             ORDER BY page."id" ASC`);
        return {
            ids: rows.filter((r) => r.stale).map((r) => r.id),
            next: rows.length === REBUILD_PAGE_SIZE ? rows[rows.length - 1]!.id : null,
        };
    }

    /** Vectors of removed attachments (one that raced the removal), removed by the rebuild. */
    static async removeDeletedRows(db: PrismaTx, ctx: Ctx): Promise<number> {
        return db.$executeRaw(Prisma.sql`
            DELETE FROM "pm"."AttachmentSearchVector" s
             USING "pm"."Attachment" a
             WHERE s."tenantId" = ${ctx.tenantId}
               AND a."tenantId" = s."tenantId"
               AND a."id" = s."attachmentId"
               AND a."deletedAt" IS NOT NULL`);
    }
}
