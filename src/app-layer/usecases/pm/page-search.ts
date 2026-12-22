/**
 * Searching pages (Islestone module A11d; Islestone's `page-search.ts`,
 * sub-phases 4.1f and 4.1g, same licensor; its owner decision 347).
 *
 * `GET /api/t/:slug/pm/search/pages?q=&limit=` (`pm_pages.view`) answers the
 * same shape as `/pm/search`, for pages only:
 *
 *   - **Titles** through `search_page_titles`, ranked by `computeRankScore`
 *     like every title hit.
 *   - **Bodies and page comments** through the page content search function
 *     (`PageSearchVectorRepository.matchPages`, its only caller): a page
 *     already found by its title keeps its title hit; the rest rank below
 *     every title match (`computeContentScore`), each saying where it matched
 *     (`body`, `comment`). Only the 2,000 most recently written matches are
 *     ranked (Islestone's decision 250); `meta.contentMatchesBounded` says
 *     when there were more.
 *   - **Visibility** is the functions' and `findSearchRows`' own predicate: a
 *     workspace page, or one of a live, unarchived project the caller sees (an
 *     archived project's pages are readable but not searched, as its items
 *     are); deleted pages and comments never match, so no hit, count, snippet
 *     or bound tells of one.
 *   - **Snippets**: the best `SNIPPET_HITS` content hits carry a window of the
 *     matched text, read from the decrypted projections under the same
 *     visibility in the same transaction; never stored.
 *
 * A route of its own, as Islestone's, so a member without `pm_pages.view`
 * keeps the item search. The query is never logged and is always a bind
 * parameter.
 */
import { assertCanReadPages } from '@/app-layer/policies/pm/page';
import { visibleProjects, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { PageCommentRepository } from '@/app-layer/repositories/pm/PageCommentRepository';
import { PageContentRepository } from '@/app-layer/repositories/pm/PageContentRepository';
import { PageRepository } from '@/app-layer/repositories/pm/PageRepository';
import { PageSearchVectorRepository, type PageSearchVectorMatch } from '@/app-layer/repositories/pm/PageSearchVectorRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { normaliseSearchQuery } from '@/lib/pm/search/query';
import { capPerType, computeContentScore, computeRankScore, sortHits } from '@/lib/pm/search/rank';
import { buildSnippet } from '@/lib/pm/search/snippet';
import { MIN_QUERY_LENGTH, SNIPPET_HITS, type SearchHit, type SearchResponse } from '@/lib/pm/search/types';

import { clampPerTypeLimit } from './search';

export interface SearchPagesOptions {
    /** Hits, 1 to `MAX_PER_TYPE_LIMIT` (default `DEFAULT_PER_TYPE_LIMIT`). */
    perTypeLimit?: number;
}

export async function searchPages(ctx: RequestContext, rawQuery: string, options: SearchPagesOptions = {}): Promise<SearchResponse> {
    await assertCanReadPages(ctx);
    const limit = clampPerTypeLimit(options.perTypeLimit);
    // The headroom lets ranking promote a strong match the database ordered below a weaker one.
    const dbLimit = limit * 3;
    const query = normaliseSearchQuery(rawQuery);
    if (query.length < MIN_QUERY_LENGTH) return emptyResponse(query, limit);

    const slug = ctx.tenantSlug ?? '';
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const [titleIds, content] = await Promise.all([
            PageRepository.searchTitleIds(db, ctx, v, query, { limit: dbLimit }),
            PageSearchVectorRepository.matchPages(db, ctx, v, query, dbLimit),
        ]);
        const titled = new Set(titleIds.map((t) => t.id));
        const contentOnly = content.matches.filter((m) => !titled.has(m.pageId));
        // One read of every matched page's row, by id, under the same visibility.
        const rows = new Map(
            (await PageRepository.findSearchRows(db, ctx, v, [...titled, ...contentOnly.map((m) => m.pageId)])).map((r) => [r.id, r] as const),
        );
        // A row that vanished between the match and the read is dropped.
        const hits: SearchHit[] = [
            ...titleIds.flatMap((t) => {
                const row = rows.get(t.id);
                return row ? [titleHit(row, query, slug)] : [];
            }),
            ...contentOnly.flatMap((match) => {
                const row = rows.get(match.pageId);
                return row ? [contentHit(row, match, slug)] : [];
            }),
        ];
        const { kept, perTypeCounts, truncated } = capPerType(sortHits(hits), limit, ['page']);
        await attachSnippets(db, ctx, v, kept, contentOnly, query);
        return { hits: kept, meta: { query, perTypeCounts, truncated, perTypeLimit: limit, contentMatchesBounded: content.bounded } };
    });
}

/** Snippets for the best `SNIPPET_HITS` body and comment hits that survived the cap. */
async function attachSnippets(
    db: PrismaTx,
    ctx: RequestContext,
    v: ProjectVisibility,
    hits: SearchHit[],
    matches: readonly PageSearchVectorMatch[],
    query: string,
): Promise<void> {
    const byPage = new Map(matches.map((m) => [m.pageId, m] as const));
    const wanted = hits.filter((h) => h.matchedIn === 'body' || h.matchedIn === 'comment').slice(0, SNIPPET_HITS);
    if (wanted.length === 0) return;
    const bodyPageIds = wanted.filter((h) => h.matchedIn === 'body').map((h) => h.id);
    const commentIds = wanted.flatMap((h) => {
        const commentId = byPage.get(h.id)?.commentId;
        return h.matchedIn === 'comment' && commentId ? [commentId] : [];
    });
    const [bodies, comments] = await Promise.all([
        PageContentRepository.searchSnippetTexts(db, ctx, v, bodyPageIds),
        PageCommentRepository.searchSnippetBodies(db, ctx, v, commentIds),
    ]);
    for (const hit of wanted) {
        const commentId = byPage.get(hit.id)?.commentId ?? null;
        const text = hit.matchedIn === 'body' ? bodies.get(hit.id) : commentId ? comments.get(commentId) : undefined;
        hit.snippet = text ? buildSnippet(text, query) : null;
    }
}

interface PageRow {
    id: string;
    title: string;
}

function titleHit(row: PageRow, query: string, slug: string): SearchHit {
    return {
        type: 'page',
        id: row.id,
        title: row.title,
        subtitle: null,
        href: `/t/${slug}/pm/pages/${row.id}`,
        score: computeRankScore(query, { type: 'page', title: row.title }),
        matchedIn: 'title',
        snippet: null,
    };
}

/** A page found in its body or a comment; the snippet is attached after the cap. */
function contentHit(row: PageRow, match: PageSearchVectorMatch, slug: string): SearchHit {
    return {
        type: 'page',
        id: row.id,
        title: row.title,
        subtitle: null,
        href: `/t/${slug}/pm/pages/${row.id}`,
        score: computeContentScore(match.rank, 'page'),
        matchedIn: match.commentId ? 'comment' : 'body',
        snippet: null,
    };
}

function emptyResponse(query: string, limit: number): SearchResponse {
    return { hits: [], meta: { query, perTypeCounts: { page: 0 }, truncated: false, perTypeLimit: limit, contentMatchesBounded: false } };
}
