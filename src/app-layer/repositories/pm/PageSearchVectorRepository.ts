/**
 * The PM module's `PageSearchVector` rows (Islestone module A11d; Islestone's
 * `PageSearchVectorRepository.ts`, sub-phase 4.1f, same licensor; its owner
 * decision 347): the full-text vectors of page bodies (`commentId` NULL, from
 * `PageContent.plainText`) and live page comments (from `PmComment.body`, the
 * comment's plain-text projection).
 *
 * THE ONE SEAM, as `SearchVectorRepository` is for work items: the only module
 * that issues SQL against the table
 * (`tests/guards/pm-page-search-vector-write-seam.test.ts`). A vector is
 * written by the code that holds the plaintext, in the transaction that writes
 * the encrypted text: the collaboration server's store path
 * (`storePageContent`) for a body, the page comment usecases for a comment;
 * the `pm-search-index-rebuild` job uses the same method. The plaintext
 * crosses to PostgreSQL only as a bind parameter of
 * `to_tsvector('pm.pm_bg_en', $1)` and is never logged; the configuration is a
 * literal in the SQL text.
 *
 * What a row holds follows its text as an item's does: a rotated key leaves it
 * alone, a deleted page keeps its rows for a restore (no search returns them),
 * an emptied body and a deleted comment lose theirs in the same transaction,
 * and a purge takes them with the page.
 *
 * The match (`matchPages`) is the SECURITY DEFINER function
 * `"pm"."search_page_contents"` (migration
 * `20270116100200_pm_page_search_vectors`): it reads the workspace from
 * `app.tenant_id` and the held modules from `app.held_modules`, filters the
 * page's and a comment's `deletedAt`, the configuration and the page's tree (a
 * workspace page, or one of a live, unarchived project in the visibility
 * input) in its own `WHERE`, and returns ids and ranks only. This module is
 * its only caller.
 */
import { randomUUID } from 'node:crypto';

import { Prisma } from '@prisma/client';

import { projectVisibilityArgs, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { SEARCH_VECTOR_REVISION, searchableText } from '@/lib/pm/search/configuration';

import { REBUILD_PAGE_SIZE, SEARCH_MATCH_CAP, SEED_BULK_MAX, type RebuildPage } from './SearchVectorRepository';

type Ctx = Pick<RequestContext, 'tenantId'>;

/** One indexed source: a page comment, or the page's body (`commentId` null). */
export interface PageSearchVectorSource {
    pageId: string;
    commentId: string | null;
}

/** One matched page: its best-ranked source. */
export interface PageSearchVectorMatch {
    pageId: string;
    /** `null`: the body matched best; otherwise that comment. */
    commentId: string | null;
    rank: number;
}

/** The matched pages of one read, and whether the candidate bound cut the matches (decision 250's rule). */
export interface PageSearchVectorMatches {
    matches: PageSearchVectorMatch[];
    bounded: boolean;
}

/** The function's rows as matches; every row carries the same `bounded`. */
export function pageMatchesOf(rows: ReadonlyArray<{ pageId: string; commentId: string | null; rank: number | string; bounded: boolean | null }>): PageSearchVectorMatches {
    return {
        matches: rows.map((r) => ({ pageId: r.pageId, commentId: r.commentId, rank: Number(r.rank) })),
        bounded: rows.some((r) => r.bounded === true),
    };
}

function rebuildPageOf(rows: ReadonlyArray<{ id: string; stale: boolean }>): RebuildPage {
    return {
        ids: rows.filter((r) => r.stale).map((r) => r.id),
        next: rows.length === REBUILD_PAGE_SIZE ? rows[rows.length - 1]!.id : null,
    };
}

export class PageSearchVectorRepository {
    /**
     * Write (or replace) one source's vector from its plaintext, in the
     * caller's transaction; an empty text (after `searchableText`) removes it.
     * `keepTime`: the rebuild re-vectorises text nobody changed and keeps the
     * row's `updatedAt`, the time its text was last written (decision 250).
     */
    static async replaceForSource(
        db: PrismaTx,
        ctx: Ctx,
        source: PageSearchVectorSource,
        plaintext: string | null | undefined,
        opts: { keepTime?: boolean } = {},
    ): Promise<void> {
        const text = searchableText(plaintext);
        if (!text) {
            await PageSearchVectorRepository.removeForSource(db, ctx, source);
            return;
        }
        const id = randomUUID();
        const time = opts.keepTime ? Prisma.sql`kept."updatedAt"` : Prisma.sql`EXCLUDED."updatedAt"`;
        if (source.commentId === null) {
            await db.$executeRaw(Prisma.sql`
                INSERT INTO "pm"."PageSearchVector" AS kept ("id", "tenantId", "pageId", "commentId", "lexemes", "configName", "revision", "updatedAt")
                VALUES (${id}, ${ctx.tenantId}, ${source.pageId}, NULL,
                        to_tsvector('pm.pm_bg_en', ${text}), 'pm.pm_bg_en', ${SEARCH_VECTOR_REVISION}, now())
                ON CONFLICT ("tenantId", "pageId") WHERE "commentId" IS NULL
                DO UPDATE SET "lexemes" = EXCLUDED."lexemes", "configName" = EXCLUDED."configName",
                              "revision" = EXCLUDED."revision", "updatedAt" = ${time}`);
            return;
        }
        await db.$executeRaw(Prisma.sql`
            INSERT INTO "pm"."PageSearchVector" AS kept ("id", "tenantId", "pageId", "commentId", "lexemes", "configName", "revision", "updatedAt")
            VALUES (${id}, ${ctx.tenantId}, ${source.pageId}, ${source.commentId},
                    to_tsvector('pm.pm_bg_en', ${text}), 'pm.pm_bg_en', ${SEARCH_VECTOR_REVISION}, now())
            ON CONFLICT ("tenantId", "commentId") WHERE "commentId" IS NOT NULL
            DO UPDATE SET "lexemes" = EXCLUDED."lexemes", "configName" = EXCLUDED."configName",
                          "revision" = EXCLUDED."revision", "updatedAt" = ${time}`);
    }

    /**
     * The scale seeder's bulk path (as `SearchVectorRepository.insertBulkForSeed`):
     * the vectors of many NEW sources in one statement, computed by PostgreSQL
     * through the same `searchableText` and configuration. Inserts only, at
     * most {@link SEED_BULK_MAX} sources; its one caller is `scripts/seed-scale/`.
     */
    static async insertBulkForSeed(
        db: PrismaTx,
        ctx: Ctx,
        sources: ReadonlyArray<PageSearchVectorSource & { plaintext: string | null }>,
    ): Promise<number> {
        if (sources.length > SEED_BULK_MAX) throw new Error(`insertBulkForSeed takes at most ${SEED_BULK_MAX} sources`);
        const ids: string[] = [];
        const pages: string[] = [];
        const comments: Array<string | null> = [];
        const texts: string[] = [];
        for (const s of sources) {
            const text = searchableText(s.plaintext);
            if (!text) continue;
            ids.push(randomUUID());
            pages.push(s.pageId);
            comments.push(s.commentId);
            texts.push(text);
        }
        if (ids.length === 0) return 0;
        return db.$executeRaw(Prisma.sql`
            INSERT INTO "pm"."PageSearchVector" ("id", "tenantId", "pageId", "commentId", "lexemes", "configName", "revision", "updatedAt")
            SELECT t."id", ${ctx.tenantId}, t."pageId", t."commentId",
                   to_tsvector('pm.pm_bg_en', t."text"), 'pm.pm_bg_en', ${SEARCH_VECTOR_REVISION}, now()
              FROM unnest(${ids}::text[], ${pages}::text[], ${comments}::text[], ${texts}::text[]) AS t("id", "pageId", "commentId", "text")`);
    }

    /** Remove one source's vector (an emptied body). */
    static async removeForSource(db: PrismaTx, ctx: Ctx, source: PageSearchVectorSource): Promise<void> {
        await db.$executeRaw(Prisma.sql`
            DELETE FROM "pm"."PageSearchVector"
             WHERE "tenantId" = ${ctx.tenantId}
               AND "pageId" = ${source.pageId}
               AND "commentId" ${source.commentId === null ? Prisma.sql`IS NULL` : Prisma.sql`= ${source.commentId}`}`);
    }

    /** Remove the vectors of a page's deleted comments (a root and its replies), in the delete's transaction. */
    static async removeForComments(db: PrismaTx, ctx: Ctx, pageId: string, commentIds: readonly string[]): Promise<void> {
        if (commentIds.length === 0) return;
        await db.$executeRaw(Prisma.sql`
            DELETE FROM "pm"."PageSearchVector"
             WHERE "tenantId" = ${ctx.tenantId}
               AND "pageId" = ${pageId}
               AND "commentId" = ANY (${[...commentIds]}::text[])`);
    }

    /**
     * The live pages, in a tree the caller reads, whose body or a live comment
     * matches the query (`websearch_to_tsquery`), best first, each once with
     * its best source; at most `cap` (at most {@link SEARCH_MATCH_CAP}). Only
     * the 2,000 most recently written matching vectors are ranked; `bounded`
     * says when there were more. The workspace is the transaction's
     * `app.tenant_id`, read by the function; `ctx` names nothing to it.
     */
    static async matchPages(db: PrismaTx, _ctx: Ctx, v: ProjectVisibility, query: string, cap: number): Promise<PageSearchVectorMatches> {
        const limit = Math.min(Math.max(1, Math.floor(cap)), SEARCH_MATCH_CAP);
        const rows = await db.$queryRaw<Array<{ pageId: string; commentId: string | null; rank: number; bounded: boolean }>>(Prisma.sql`
            SELECT m."pageId", m."commentId", m."rank", m."bounded"
              FROM "pm"."search_page_contents"(${query}::text, ${projectVisibilityArgs(v)}, ${limit}::integer) m`);
        return pageMatchesOf(rows);
    }

    // ── The rebuild (search-index-rebuild) ──────────────────────────────

    /**
     * Of `pageIds` (one page of the rebuild's walk over the pages that hold a
     * plain-text projection, `PageContentRepository.storedBodyPage`), the
     * ones whose body vector is missing, older than the revision or of another
     * configuration (all of them when `force`), each probed by its own key
     * (`PageSearchVector_one_per_body`).
     */
    static async staleBodies(db: PrismaTx, ctx: Ctx, pageIds: readonly string[], opts: { force: boolean }): Promise<string[]> {
        if (pageIds.length === 0) return [];
        if (opts.force) return [...pageIds];
        // A scalar subquery per page: always one probe of the page's own vector
        // (`PageSearchVector_one_per_body`), never a join that reads the
        // workspace's every body vector (issue #79's rule).
        const rows = await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT page."id"
              FROM unnest(${[...pageIds]}::text[]) AS page("id")
             WHERE NOT COALESCE((
                    SELECT v."revision" >= ${SEARCH_VECTOR_REVISION} AND v."configName" = 'pm.pm_bg_en'
                      FROM "pm"."PageSearchVector" v
                     WHERE v."tenantId" = ${ctx.tenantId}
                       AND v."pageId" = page."id"
                       AND v."commentId" IS NULL), false)
             ORDER BY page."id" ASC`);
        return rows.map((r) => r.id);
    }

    /**
     * One page of the rebuild's walk over live page comments (issue #79's
     * shape, as `SearchVectorRepository.staleCommentPage`): the next
     * {@link REBUILD_PAGE_SIZE} after `afterId` in id order
     * (`PmComment_page_search_live_ids`), and of those the ones whose vector is
     * missing or stale, each probed by a scalar subquery on its own key
     * (`PageSearchVector_one_per_comment`).
     */
    static async staleCommentPage(db: PrismaTx, ctx: Ctx, afterId: string | null, opts: { force: boolean }): Promise<RebuildPage> {
        const after = afterId === null ? Prisma.empty : Prisma.sql`AND c."id" > ${afterId}`;
        const rows = await db.$queryRaw<Array<{ id: string; stale: boolean }>>(Prisma.sql`
            SELECT page."id",
                   (${opts.force} OR NOT COALESCE((
                        SELECT v."revision" >= ${SEARCH_VECTOR_REVISION} AND v."configName" = 'pm.pm_bg_en'
                          FROM "pm"."PageSearchVector" v
                         WHERE v."tenantId" = ${ctx.tenantId}
                           AND v."commentId" = page."id"), false)) AS "stale"
              FROM (
                SELECT c."id"
                  FROM "pm"."PmComment" c
                 WHERE c."tenantId" = ${ctx.tenantId}
                   AND c."pageId" IS NOT NULL
                   AND c."deletedAt" IS NULL
                   ${after}
                 ORDER BY c."id" ASC
                 LIMIT ${REBUILD_PAGE_SIZE}
              ) page
             ORDER BY page."id" ASC`);
        return rebuildPageOf(rows);
    }

    /** The decrypted plain-text projections of one rebuild page of live page comments. */
    static async commentTexts(db: PrismaTx, ctx: Ctx, ids: readonly string[]): Promise<Array<{ id: string; pageId: string; body: string }>> {
        if (ids.length === 0) return [];
        const rows = await db.pmComment.findMany({
            where: { tenantId: ctx.tenantId, id: { in: [...ids] }, deletedAt: null, pageId: { not: null } },
            take: REBUILD_PAGE_SIZE,
            select: { id: true, pageId: true, body: true },
        });
        return rows.flatMap((r) => (r.pageId === null ? [] : [{ id: r.id, pageId: r.pageId, body: r.body }]));
    }

    /** Vectors of deleted page comments (one that raced the delete), removed by the rebuild. */
    static async removeDeletedCommentRows(db: PrismaTx, ctx: Ctx): Promise<number> {
        return db.$executeRaw(Prisma.sql`
            DELETE FROM "pm"."PageSearchVector" s
             USING "pm"."PmComment" c
             WHERE s."tenantId" = ${ctx.tenantId}
               AND c."tenantId" = s."tenantId"
               AND c."id" = s."commentId"
               AND c."deletedAt" IS NOT NULL`);
    }
}
