/**
 * The PM module's `SearchVector` rows (Islestone module A11a; Islestone's
 * `SearchVectorRepository.ts`, sub-phase 2.7f, same licensor; its owner
 * decisions 124, 126, 245 and 250): the full-text vectors of work item
 * descriptions and comments.
 *
 * THE ONE SEAM. This is the only module that issues SQL against the table
 * (`tests/guards/pm-search-vector-write-seam.test.ts`). A vector is written by
 * the usecase that holds the plaintext, in the transaction that writes the
 * encrypted text, through `replaceForSource`; the nightly and on-demand
 * `pm-search-index-rebuild` job uses the same method. The plaintext crosses to
 * PostgreSQL only as a bind parameter of `to_tsvector('pm.pm_bg_en', $1)` and
 * is never logged. The configuration is spelled as a literal in the SQL text,
 * never a parameter (`tests/guards/pm-search-definer-functions.test.ts`): a
 * planner matches an expression index only on a constant.
 *
 * What a row holds is a derivative in plain text: the stems of an encrypted
 * description or comment and where they stood, never the text (decision 124).
 * So a rotation of the workspace's key rewrites the text and leaves the
 * vectors alone; a deleted item keeps its rows, which no search returns and a
 * restore finds in place; a deleted comment's or cleared description's row is
 * removed in the same transaction; a purge takes them with the item.
 *
 * The match (`matchItems`) is the SECURITY DEFINER function
 * `"pm"."search_item_contents"` (decision 245; migration
 * `20270116100100_pm_search_vectors`): under row-level security `@@` could not
 * be an index condition, so the function, which reads the workspace from
 * `app.tenant_id` and the held modules from `app.held_modules` itself, filters
 * the workspace, the item's and a comment's `deletedAt`, the configuration and
 * project visibility in its own `WHERE`, and returns ids and ranks only. It
 * ranks a bounded candidate set (decision 250): at most
 * {@link CONTENT_CANDIDATE_BOUND} matching vectors, walked most recently
 * updated first on `SearchVector_search_recent`, and says when the bound cut
 * the matches (`bounded`). The rebuild's reads stay plain SQL under row-level
 * security, in pages bounded to their own rows.
 */
import { randomUUID } from 'node:crypto';

import { Prisma } from '@prisma/client';

import { projectVisibilityArgs, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { SEARCH_VECTOR_REVISION, searchableText } from '@/lib/pm/search/configuration';

/** One indexed text: a comment, or the item's description (`commentId` null). */
export interface SearchVectorSource {
    workItemId: string;
    commentId: string | null;
}

/** One matched item: its best-ranked source. */
export interface SearchVectorMatch {
    workItemId: string;
    /** `null`: the description matched best; otherwise that comment. */
    commentId: string | null;
    rank: number;
}

/** The matched items of one read, and whether the candidate bound cut the matches (decision 250). */
export interface SearchVectorMatches {
    matches: SearchVectorMatch[];
    /**
     * More live, visible vectors matched than {@link CONTENT_CANDIDATE_BOUND}:
     * the matches were ranked among the most recently written ones only.
     */
    bounded: boolean;
}

/**
 * One page of the rebuild's walk: the stale sources among the page's rows,
 * and the cursor of the next page (null when the walk is over).
 */
export interface RebuildPage {
    ids: string[];
    next: string | null;
}

/**
 * The function's rows as matches. Every row carries the same `bounded`; no
 * row (nothing matched) is never bounded.
 */
export function matchesOf(rows: ReadonlyArray<{ workItemId: string; commentId: string | null; rank: number | string; bounded: boolean | null }>): SearchVectorMatches {
    return {
        matches: rows.map((r) => ({ workItemId: r.workItemId, commentId: r.commentId, rank: Number(r.rank) })),
        bounded: rows.some((r) => r.bounded === true),
    };
}

function rebuildPageOf(rows: ReadonlyArray<{ id: string; stale: boolean }>): RebuildPage {
    return {
        ids: rows.filter((r) => r.stale).map((r) => r.id),
        next: rows.length === REBUILD_PAGE_SIZE ? rows[rows.length - 1]!.id : null,
    };
}

/** The most matched items one read returns (the list filter's bound). */
export const SEARCH_MATCH_CAP = 1000;

/**
 * The most matching vectors a content match ranks (owner decision 250): the
 * function walks the matches newest first (the vector's `updatedAt`, the
 * time its text was last written) and ranks the first this many. Fixed in
 * `search_item_contents`'s body; this constant names it for the docs and
 * the tests.
 */
export const CONTENT_CANDIDATE_BOUND = 2000;

/** One page of sources the rebuild reads. */
export const REBUILD_PAGE_SIZE = 500;

/** The most sources one bulk seed statement writes (`insertBulkForSeed`). */
export const SEED_BULK_MAX = 10_000;

export class SearchVectorRepository {
    /**
     * Write (or replace) one source's vector from its plaintext, in the
     * caller's transaction; an empty text (after `searchableText`) removes it.
     */
    static async replaceForSource(
        db: PrismaTx,
        ctx: RequestContext,
        source: SearchVectorSource,
        plaintext: string | null | undefined,
        opts: { keepTime?: boolean } = {},
    ): Promise<void> {
        const text = searchableText(plaintext);
        if (!text) {
            await SearchVectorRepository.removeForSource(db, ctx, source);
            return;
        }
        const id = randomUUID();
        // The row's `updatedAt` is when its source's text was last written:
        // the content match walks it newest first (decision 250). The rebuild
        // re-vectorises text nobody changed, so it keeps an existing row's.
        const time = opts.keepTime ? Prisma.sql`kept."updatedAt"` : Prisma.sql`EXCLUDED."updatedAt"`;
        if (source.commentId === null) {
            await db.$executeRaw(Prisma.sql`
                INSERT INTO "pm"."SearchVector" AS kept ("id", "tenantId", "workItemId", "commentId", "lexemes", "configName", "revision", "updatedAt")
                VALUES (${id}, ${ctx.tenantId}, ${source.workItemId}, NULL,
                        to_tsvector('pm.pm_bg_en', ${text}), 'pm.pm_bg_en', ${SEARCH_VECTOR_REVISION}, now())
                ON CONFLICT ("tenantId", "workItemId") WHERE "commentId" IS NULL
                DO UPDATE SET "lexemes" = EXCLUDED."lexemes", "configName" = EXCLUDED."configName",
                              "revision" = EXCLUDED."revision", "updatedAt" = ${time}`);
            return;
        }
        await db.$executeRaw(Prisma.sql`
            INSERT INTO "pm"."SearchVector" AS kept ("id", "tenantId", "workItemId", "commentId", "lexemes", "configName", "revision", "updatedAt")
            VALUES (${id}, ${ctx.tenantId}, ${source.workItemId}, ${source.commentId},
                    to_tsvector('pm.pm_bg_en', ${text}), 'pm.pm_bg_en', ${SEARCH_VECTOR_REVISION}, now())
            ON CONFLICT ("tenantId", "commentId") WHERE "commentId" IS NOT NULL
            DO UPDATE SET "lexemes" = EXCLUDED."lexemes", "configName" = EXCLUDED."configName",
                          "revision" = EXCLUDED."revision", "updatedAt" = ${time}`);
    }

    /**
     * The scale seeder's bulk path (Islestone's Hardening H2a): the vectors of
     * many NEW sources in one statement, each computed by PostgreSQL from its plaintext through the same
     * `searchableText` and the same configuration as `replaceForSource`, so a
     * seeded vector equals the one the seam would have written. Inserts only,
     * at most {@link SEED_BULK_MAX} sources; an empty text writes nothing. Its
     * one caller is `scripts/pm-seed-scale/` (`tests/guards/pm-search-vector-write-seam.test.ts`
     * pins it): the application writes a vector through `replaceForSource`,
     * in the transaction that writes the text. Returns the rows written.
     */
    static async insertBulkForSeed(
        db: Pick<PrismaTx, '$executeRaw'>,
        ctx: Pick<RequestContext, 'tenantId'>,
        sources: ReadonlyArray<SearchVectorSource & { plaintext: string | null }>,
    ): Promise<number> {
        if (sources.length > SEED_BULK_MAX) throw new Error(`insertBulkForSeed takes at most ${SEED_BULK_MAX} sources`);
        const ids: string[] = [];
        const items: string[] = [];
        const comments: Array<string | null> = [];
        const texts: string[] = [];
        for (const s of sources) {
            const text = searchableText(s.plaintext);
            if (!text) continue;
            ids.push(randomUUID());
            items.push(s.workItemId);
            comments.push(s.commentId);
            texts.push(text);
        }
        if (ids.length === 0) return 0;
        return db.$executeRaw(Prisma.sql`
            INSERT INTO "pm"."SearchVector" ("id", "tenantId", "workItemId", "commentId", "lexemes", "configName", "revision", "updatedAt")
            SELECT t."id", ${ctx.tenantId}, t."workItemId", t."commentId",
                   to_tsvector('pm.pm_bg_en', t."text"), 'pm.pm_bg_en', ${SEARCH_VECTOR_REVISION}, now()
              FROM unnest(${ids}::text[], ${items}::text[], ${comments}::text[], ${texts}::text[]) AS t("id", "workItemId", "commentId", "text")`);
    }

    /** Remove one source's vector (a cleared description, a deleted comment). */
    static async removeForSource(db: PrismaTx, ctx: RequestContext, source: SearchVectorSource): Promise<void> {
        await db.$executeRaw(Prisma.sql`
            DELETE FROM "pm"."SearchVector"
             WHERE "tenantId" = ${ctx.tenantId}
               AND "workItemId" = ${source.workItemId}
               AND "commentId" ${source.commentId === null ? Prisma.sql`IS NULL` : Prisma.sql`= ${source.commentId}`}`);
    }

    /**
     * The live, visible items whose description or a live comment matches the
     * query (`websearch_to_tsquery`: words, "phrases", `or`, `-word`), best
     * first, each once with its best source; at most `cap` (at most
     * {@link SEARCH_MATCH_CAP}, which the function also caps). Only the
     * {@link CONTENT_CANDIDATE_BOUND} most recently written matching vectors
     * are ranked (decision 250); `bounded` says when there were more. The
     * workspace is the transaction's `app.tenant_id`, read by the function;
     * `ctx` names nothing to it.
     */
    static async matchItems(db: PrismaTx, _ctx: RequestContext, v: ProjectVisibility, query: string, cap: number): Promise<SearchVectorMatches> {
        const limit = Math.min(Math.max(1, Math.floor(cap)), SEARCH_MATCH_CAP);
        const rows = await db.$queryRaw<Array<{ workItemId: string; commentId: string | null; rank: number; bounded: boolean }>>(Prisma.sql`
            SELECT m."workItemId", m."commentId", m."rank", m."bounded"
              FROM "pm"."search_item_contents"(${query}::text, ${projectVisibilityArgs(v)}, ${limit}::integer) m`);
        return matchesOf(rows);
    }

    /**
     * The stems of these words, each through the same configuration as every
     * vector and query: for texts compared here and stored nowhere (roadmap
     * 7.2a: intake requests, which are never indexed). A word on the English
     * stop list has none. It is given words, never a text, so what a person
     * wrote does not cross to the database as they wrote it.
     */
    static async stemsOf(db: PrismaTx, words: readonly string[]): Promise<Map<string, string[]>> {
        if (words.length === 0) return new Map();
        const rows = await db.$queryRaw<Array<{ word: string; stems: string[] }>>(Prisma.sql`
            SELECT t."word", tsvector_to_array(to_tsvector('pm.pm_bg_en', t."word")) AS "stems"
              FROM unnest(${[...words]}::text[]) AS t("word")`);
        return new Map(rows.map((r) => [r.word, r.stems] as const));
    }

    // ── The rebuild (pm-search-index-rebuild) ──────────────────────────────

    /**
     * One page of the rebuild's walk over work items with a description: the
     * next {@link REBUILD_PAGE_SIZE} of them after `afterId` in id order, and of those the ones whose description vector is missing, older
     * than the current revision or built with another configuration (all of
     * them when `force`). The page reads only its own rows: the items by the
     * `(id, tenantId)` key from the cursor, then each one's vector through
     * `SearchVector_one_per_description`, never the workspace's whole vector
     * table. `next` is the last item the page read (the cursor of the next
     * page), or null when the walk is over. Deleted items are included: a
     * restore needs no rebuild. Ids only; the caller reads the text through
     * the decrypting client.
     */
    static async staleDescriptionPage(db: PrismaTx, ctx: RequestContext, afterId: string | null, opts: { force: boolean }): Promise<RebuildPage> {
        const after = afterId === null ? Prisma.empty : Prisma.sql`AND w."id" > ${afterId}`;
        const rows = await db.$queryRaw<Array<{ id: string; stale: boolean }>>(Prisma.sql`
            SELECT page."id",
                   (${opts.force} OR s."revision" IS NULL OR s."revision" < ${SEARCH_VECTOR_REVISION} OR s."configName" <> 'pm.pm_bg_en') AS "stale"
              FROM (
                SELECT w."id"
                  FROM "pm"."WorkItem" w
                 WHERE w."tenantId" = ${ctx.tenantId}
                   AND w."description" IS NOT NULL
                   ${after}
                 ORDER BY w."id" ASC
                 LIMIT ${REBUILD_PAGE_SIZE}
              ) page
              LEFT JOIN LATERAL (
                SELECT v."revision", v."configName"
                  FROM "pm"."SearchVector" v
                 WHERE v."tenantId" = ${ctx.tenantId}
                   AND v."workItemId" = page."id"
                   AND v."commentId" IS NULL
              ) s ON true
             ORDER BY page."id" ASC`);
        return rebuildPageOf(rows);
    }

    /** As {@link staleDescriptionPage}, for live comments (`SearchVector_one_per_comment`). */
    static async staleCommentPage(db: PrismaTx, ctx: RequestContext, afterId: string | null, opts: { force: boolean }): Promise<RebuildPage> {
        const after = afterId === null ? Prisma.empty : Prisma.sql`AND c."id" > ${afterId}`;
        const rows = await db.$queryRaw<Array<{ id: string; stale: boolean }>>(Prisma.sql`
            SELECT page."id",
                   (${opts.force} OR s."revision" IS NULL OR s."revision" < ${SEARCH_VECTOR_REVISION} OR s."configName" <> 'pm.pm_bg_en') AS "stale"
              FROM (
                SELECT c."id"
                  FROM "pm"."PmComment" c
                 WHERE c."tenantId" = ${ctx.tenantId}
                   AND c."deletedAt" IS NULL
                   AND c."workItemId" IS NOT NULL
                   ${after}
                 ORDER BY c."id" ASC
                 LIMIT ${REBUILD_PAGE_SIZE}
              ) page
              LEFT JOIN LATERAL (
                SELECT v."revision", v."configName"
                  FROM "pm"."SearchVector" v
                 WHERE v."tenantId" = ${ctx.tenantId}
                   AND v."commentId" = page."id"
              ) s ON true
             ORDER BY page."id" ASC`);
        return rebuildPageOf(rows);
    }

    /**
     * The decrypted descriptions of one rebuild page, by id. Deleted items
     * are read too, BY DESIGN (a restore needs no rebuild); this read feeds
     * only `replaceForSource`, never a person. At most one page.
     */
    static async descriptionTexts(db: PrismaTx, ctx: RequestContext, ids: readonly string[]): Promise<Map<string, string | null>> {
        if (ids.length === 0) return new Map();
        const rows = await db.workItem.findMany({
            where: { tenantId: ctx.tenantId, id: { in: [...ids] } },
            take: REBUILD_PAGE_SIZE,
            select: { id: true, description: true },
        });
        return new Map(rows.map((r) => [r.id, r.description] as const));
    }

    /** The decrypted bodies of one rebuild page of live comments, by id. */
    static async commentTexts(db: PrismaTx, ctx: RequestContext, ids: readonly string[]): Promise<Array<{ id: string; workItemId: string; body: string }>> {
        if (ids.length === 0) return [];
        // Item comments only: a page comment has no item (page search is its own part).
        const rows = await db.pmComment.findMany({
            where: { tenantId: ctx.tenantId, id: { in: [...ids] }, deletedAt: null, workItemId: { not: null } },
            take: REBUILD_PAGE_SIZE,
            select: { id: true, workItemId: true, body: true },
        });
        return rows.flatMap((r) => (r.workItemId === null ? [] : [{ id: r.id, workItemId: r.workItemId, body: r.body }]));
    }

    /**
     * Rows a source no longer has a reason to keep: a deleted comment's vector
     * (one that raced the delete). Removed by the rebuild so a search never
     * reads them, even past the join's filter.
     */
    static async removeDeletedCommentRows(db: PrismaTx, ctx: RequestContext): Promise<number> {
        return db.$executeRaw(Prisma.sql`
            DELETE FROM "pm"."SearchVector" s
             USING "pm"."PmComment" c
             WHERE s."tenantId" = ${ctx.tenantId}
               AND c."tenantId" = s."tenantId"
               AND c."id" = s."commentId"
               AND c."deletedAt" IS NOT NULL`);
    }
}
