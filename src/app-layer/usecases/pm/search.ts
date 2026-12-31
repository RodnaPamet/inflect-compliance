/**
 * Search over the PM module (Islestone module A11b; Islestone's
 * `usecases/search.ts`, sub-phases 2.7b and 2.7f, same licensor, which began
 * as this repository's `src/app-layer/usecases/search.ts`): work items by
 * title, key, description and comment, projects by name and key prefix.
 *
 *   - **The gate.** The route asks `pm_projects.view` and this usecase asks
 *     the module gate and the same key (`assertCanReadWorkConfig`). Work items
 *     are a second domain: a caller without `pm_work_items.view` (a custom
 *     role) gets project hits only and a zero work-item count, never a refusal
 *     and never a withheld count.
 *   - **Visibility is the repository's predicate.** `visibleProjects(ctx)`
 *     goes to every read; a deleted item, a deleted or archived project and a
 *     project outside a GUEST's grant (all of them until Islestone's 8.4 is
 *     ported) never match, so no hit, count, snippet or bound tells of one.
 *   - **A typed key** (`WEB-12`, a retired prefix, or a key left by a move)
 *     resolves first, as the item's page resolves it, and joins the title read
 *     as one more candidate, so it passes the same visibility and ranks first
 *     (its key is an exact code match). A key no item here has is tried as one
 *     an import kept (A39a; Islestone's decision 840), so `ABC-12` pasted from
 *     Jira finds the item it became.
 *   - **The query is never logged** and is always a bind parameter.
 *   - **Descriptions and comments:** their stored vectors are matched
 *     (`SearchVectorRepository.matchItems`), an item already found by its
 *     title keeps its title hit, and the rest rank below every title match.
 *     The best `SNIPPET_HITS` carry a snippet of the matched text, decrypted
 *     and read under the same visibility in the same transaction; nothing is
 *     stored. Only the most recently written matches are ranked (Islestone's
 *     decision 250); `meta.contentMatchesBounded` says when there were more.
 *   - **Not searched:** intake requests, templates and personal data
 *     (Islestone's decision 124). Attachments' names wait for their area;
 *     pages are A11d's own route.
 */
import { formatKey, parseKey } from '@/app-layer/domain/pm/work-item-key';
import { visibleProjects, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { assertCanReadWorkConfig } from '@/app-layer/policies/pm/work-config';
import { mayReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { ImportedEntityRepository } from '@/app-layer/repositories/pm/ImportRepository';
import { ProjectRepository, type ProjectSearchRow } from '@/app-layer/repositories/pm/ProjectRepository';
import { SearchVectorRepository, type SearchVectorMatch, type SearchVectorMatches } from '@/app-layer/repositories/pm/SearchVectorRepository';
import { WorkItemRepository, type WorkItemSearchRow } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { normaliseSearchQuery } from '@/lib/pm/search/query';
import { capPerType, computeContentScore, computeRankScore, sortHits } from '@/lib/pm/search/rank';
import { buildSnippet } from '@/lib/pm/search/snippet';
import { DEFAULT_PER_TYPE_LIMIT, MAX_PER_TYPE_LIMIT, MIN_QUERY_LENGTH, SNIPPET_HITS, type SearchHit, type SearchResponse } from '@/lib/pm/search/types';

/** A caller without `pm_work_items.view` matches no contents. */
const NO_CONTENT_MATCHES: SearchVectorMatches = { matches: [], bounded: false };

export interface SearchWorkspaceOptions {
    /** Hits per type, 1 to `MAX_PER_TYPE_LIMIT` (default `DEFAULT_PER_TYPE_LIMIT`). */
    perTypeLimit?: number;
}

export async function searchWorkspace(
    ctx: RequestContext,
    rawQuery: string,
    options: SearchWorkspaceOptions = {},
): Promise<SearchResponse> {
    await assertCanReadWorkConfig(ctx);
    const searchItems = mayReadWorkItems(ctx);

    const limit = clampPerTypeLimit(options.perTypeLimit);
    // The headroom lets ranking promote a strong match the database ordered
    // below a weaker one (its order is a candidate order, not the rank).
    const dbLimit = limit * 3;

    const query = normaliseSearchQuery(rawQuery);
    if (query.length < MIN_QUERY_LENGTH) return emptyResponse(query, limit);

    const slug = ctx.tenantSlug ?? '';
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const keyHitId = searchItems ? await keyHitIdFor(db, ctx, v, query) : null;
        // The three matches are the search functions (Islestone's decision 245):
        // ids and ranks only, read on their indexes under row-level security.
        const [titleIds, projectIds, content] = await Promise.all([
            searchItems ? WorkItemRepository.searchTitleIds(db, ctx, v, query, { limit: dbLimit, keyHitId }) : Promise.resolve([]),
            ProjectRepository.searchNameIds(db, ctx, v, query, { limit: dbLimit }),
            searchItems ? SearchVectorRepository.matchItems(db, ctx, v, query, dbLimit) : Promise.resolve(NO_CONTENT_MATCHES),
        ]);
        const contentMatches = content.matches;

        const titled = new Set(titleIds.map((t) => t.id));
        const contentOnly = contentMatches.filter((m) => !titled.has(m.workItemId));
        // One read of every matched item's row, by id, under the same visibility.
        const [itemRows, projects] = await Promise.all([
            WorkItemRepository.findSearchRows(db, ctx, v, [...titled, ...contentOnly.map((m) => m.workItemId)]),
            orderedProjectRows(db, ctx, v, projectIds),
        ]);
        const rowsById = new Map(itemRows.map((r) => [r.id, r] as const));
        // A row that vanished between the match and the read is dropped.
        const items = titleIds.flatMap((t) => rowsById.get(t.id) ?? []);
        const contentRows = contentOnly.flatMap((match) => {
            const row = rowsById.get(match.workItemId);
            return row ? [{ row, match }] : [];
        });

        const hits: SearchHit[] = [
            ...items.map((row) => workItemHit(row, query, slug)),
            ...contentRows.map(({ row, match }) => contentHit(row, match, slug)),
            ...projects.map((row) => projectHit(row, query, slug)),
        ];
        // Rank, then cap: the strongest hits of each type survive.
        const { kept, perTypeCounts, truncated } = capPerType(sortHits(hits), limit);
        await attachSnippets(db, ctx, v, kept, contentOnly, query);
        // Decision 250: only the most recent content matches were ranked.
        return { hits: kept, meta: { query, perTypeCounts, truncated, perTypeLimit: limit, contentMatchesBounded: content.bounded } };
    });
}

/** The matched projects' rows, in the match's order. */
async function orderedProjectRows(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, matches: ReadonlyArray<{ id: string }>): Promise<ProjectSearchRow[]> {
    if (matches.length === 0) return [];
    const rows = new Map((await ProjectRepository.findSearchRows(db, ctx, v, matches.map((m) => m.id))).map((r) => [r.id, r] as const));
    return matches.flatMap((m) => rows.get(m.id) ?? []);
}

/**
 * Snippets for the best `SNIPPET_HITS` description and comment hits that
 * survived the cap: one decrypting read of each kind, under the caller's
 * visibility. Every other hit keeps `snippet: null`.
 */
async function attachSnippets(
    db: PrismaTx,
    ctx: RequestContext,
    v: ProjectVisibility,
    hits: SearchHit[],
    matches: readonly SearchVectorMatch[],
    query: string,
): Promise<void> {
    const byItem = new Map(matches.map((m) => [m.workItemId, m] as const));
    const wanted = hits.filter((h) => h.type === 'workItem' && (h.matchedIn === 'description' || h.matchedIn === 'comment')).slice(0, SNIPPET_HITS);
    if (wanted.length === 0) return;
    const descriptionItemIds = wanted.filter((h) => h.matchedIn === 'description').map((h) => h.id);
    const commentIds = wanted.flatMap((h) => {
        const commentId = byItem.get(h.id)?.commentId;
        return h.matchedIn === 'comment' && commentId ? [commentId] : [];
    });
    const texts = await WorkItemRepository.searchSnippetSources(db, ctx, v, { descriptionItemIds, commentIds });
    for (const hit of wanted) {
        const commentId = byItem.get(hit.id)?.commentId ?? null;
        const text = hit.matchedIn === 'description' ? texts.descriptions.get(hit.id) : commentId ? texts.comments.get(commentId) : undefined;
        hit.snippet = text ? buildSnippet(text, query) : null;
    }
}

/** The per-type cap: a positive integer, at most `MAX_PER_TYPE_LIMIT`. */
export function clampPerTypeLimit(raw: number | undefined): number {
    if (raw === undefined || !Number.isFinite(raw) || raw < 1) return DEFAULT_PER_TYPE_LIMIT;
    return Math.min(Math.floor(raw), MAX_PER_TYPE_LIMIT);
}

/**
 * The item a typed key names, as its page resolves it: the project's current
 * or retired prefix, then the number, then an alias left by a move. Visibility
 * is applied again by the title read.
 */
async function ownKeyHitId(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, query: string): Promise<string | null> {
    const parsed = parseKey(query);
    if (!parsed) return null;
    const prefix = await ProjectRepository.projectIdForPrefix(db, ctx, parsed.prefix);
    if (!prefix) return null;
    const live = await WorkItemRepository.findByNumber(db, ctx, v, prefix.projectId, parsed.number);
    if (live) return live.id;
    return (await WorkItemRepository.findAlias(db, ctx, prefix.projectId, parsed.number))?.workItemId ?? null;
}

/** A key as another tool writes one: its project's may be longer than a prefix here, or hold an underscore. */
const SOURCE_KEY = /^[A-Za-z][A-Za-z0-9_]{0,49}-\d{1,10}$/;

/** The item a typed key names here, else the item an import made of the source's (decision 840). */
async function keyHitIdFor(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, query: string): Promise<string | null> {
    const own = await ownKeyHitId(db, ctx, v, query);
    if (own) return own;
    const key = query.trim();
    return SOURCE_KEY.test(key) ? ImportedEntityRepository.itemIdBySourceKey(db, ctx, key) : null;
}

/** `key` when the query is the code (a key, a prefix) or its start; `title` otherwise. */
function titleSource(query: string, code: string): 'title' | 'key' {
    const q = query.trim().toLowerCase();
    return q !== '' && code.toLowerCase().startsWith(q) ? 'key' : 'title';
}

function workItemHit(row: WorkItemSearchRow, query: string, slug: string): SearchHit {
    const key = formatKey(row.keyPrefix, row.number);
    return {
        type: 'workItem',
        id: row.id,
        title: row.title,
        subtitle: key,
        href: `/t/${slug}/pm/work-items/${encodeURIComponent(key)}`,
        score: computeRankScore(query, { type: 'workItem', title: row.title, code: key }),
        matchedIn: titleSource(query, key),
        snippet: null,
    };
}

/** A work item found in its description or a comment; the snippet is attached after the cap. */
function contentHit(row: WorkItemSearchRow, match: SearchVectorMatch, slug: string): SearchHit {
    const key = formatKey(row.keyPrefix, row.number);
    return {
        type: 'workItem',
        id: row.id,
        title: row.title,
        subtitle: key,
        href: `/t/${slug}/pm/work-items/${encodeURIComponent(key)}`,
        score: computeContentScore(match.rank),
        matchedIn: match.commentId ? 'comment' : 'description',
        snippet: null,
    };
}

function projectHit(row: ProjectSearchRow, query: string, slug: string): SearchHit {
    return {
        type: 'project',
        id: row.id,
        title: row.name,
        subtitle: row.keyPrefix,
        href: `/t/${slug}/pm/projects/${encodeURIComponent(row.keyPrefix)}`,
        score: computeRankScore(query, { type: 'project', title: row.name, code: row.keyPrefix }),
        matchedIn: titleSource(query, row.keyPrefix),
        snippet: null,
    };
}

function emptyResponse(query: string, limit: number): SearchResponse {
    return {
        hits: [],
        meta: { query, perTypeCounts: { workItem: 0, project: 0 }, truncated: false, perTypeLimit: limit, contentMatchesBounded: false },
    };
}
