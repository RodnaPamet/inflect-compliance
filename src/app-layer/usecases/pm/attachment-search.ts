/**
 * Searching the PM module's attachments by name (Islestone module A32g;
 * Islestone's `attachment-search.ts`, sub-phases 4.4b and 4.4c, same licensor; its
 * owner decision 452).
 *
 * `GET /api/t/:slug/pm/search/files?q=&limit=` answers work items found by the name
 * of one of their listed attachments, or of a live comment's, and
 * `/pm/search/page-files` pages, in the shape of `/pm/search`: each item or page
 * once, by its best attachment, `matchedIn: 'attachment'` with a window of the
 * file's name as the snippet. The match is
 * `AttachmentSearchVectorRepository`'s, under the caller's visibility and bounded to
 * the 2,000 most recently attached (Islestone's decision 250); the name shown is
 * decrypted by id in the same transaction and never stored.
 *
 * **Never evidence of a check result** (its decision 477) nor a checklist record's
 * filed PDF: neither is indexed.
 *
 * Routes of their own, as `/pm/search/pages` is, so the item search keeps its
 * statements. Whoever may not read work items finds none here, as in `/pm/search`,
 * and nothing is asked while the deployment keeps files closed. The query is never
 * logged and is always a bind parameter.
 */
import { formatKey } from '@/app-layer/domain/pm/work-item-key';
import { assertCanReadPages } from '@/app-layer/policies/pm/page';
import { visibleProjects, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { assertCanReadWorkConfig } from '@/app-layer/policies/pm/work-config';
import { mayReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { AttachmentSearchVectorRepository, type AttachmentNameMatches } from '@/app-layer/repositories/pm/AttachmentSearchVectorRepository';
import { PageRepository } from '@/app-layer/repositories/pm/PageRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { isPmFilesOpen } from '@/lib/pm/files/config';
import { normaliseSearchQuery } from '@/lib/pm/search/query';
import { capPerType, computeContentScore, sortHits } from '@/lib/pm/search/rank';
import { buildSnippet } from '@/lib/pm/search/snippet';
import { MIN_QUERY_LENGTH, type SearchHit, type SearchResponse } from '@/lib/pm/search/types';

import { clampPerTypeLimit } from './search';

export interface SearchFilesOptions {
    /** Hits, 1 to `MAX_PER_TYPE_LIMIT` (default `DEFAULT_PER_TYPE_LIMIT`). */
    perTypeLimit?: number;
}

/** What the item or the page of a match adds to its hit. */
type Owner = Pick<SearchHit, 'title' | 'subtitle' | 'href'>;
type OwnerType = 'workItem' | 'page';

interface NameSearch {
    type: OwnerType;
    match: (db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, query: string, cap: number) => Promise<AttachmentNameMatches>;
    /** The matched owners' rows by id, under the same visibility. */
    owners: (db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, ids: string[]) => Promise<Map<string, Owner>>;
}

const ITEMS: NameSearch = {
    type: 'workItem',
    match: (db, ctx, v, query, cap) => AttachmentSearchVectorRepository.matchItems(db, ctx, v, query, cap),
    owners: async (db, ctx, v, ids) =>
        new Map(
            (await WorkItemRepository.findSearchRows(db, ctx, v, ids)).map((row) => {
                const key = formatKey(row.keyPrefix, row.number);
                return [row.id, { title: row.title, subtitle: key, href: `/t/${ctx.tenantSlug ?? ''}/pm/work-items/${encodeURIComponent(key)}` }] as const;
            }),
        ),
};

const PAGES: NameSearch = {
    type: 'page',
    match: (db, ctx, v, query, cap) => AttachmentSearchVectorRepository.matchPages(db, ctx, v, query, cap),
    owners: async (db, ctx, v, ids) =>
        new Map((await PageRepository.findSearchRows(db, ctx, v, ids)).map((row) => [row.id, { title: row.title, subtitle: null, href: `/t/${ctx.tenantSlug ?? ''}/pm/pages/${row.id}` }] as const)),
};

const emptyResponse = (query: string, type: OwnerType, limit: number, bounded = false): SearchResponse => ({
    hits: [],
    meta: { query, perTypeCounts: { [type]: 0 }, truncated: false, perTypeLimit: limit, contentMatchesBounded: bounded },
});

async function searchNames(ctx: RequestContext, { type, match, owners }: NameSearch, rawQuery: string, options: SearchFilesOptions, may: boolean): Promise<SearchResponse> {
    const limit = clampPerTypeLimit(options.perTypeLimit);
    const query = normaliseSearchQuery(rawQuery);
    if (!may || query.length < MIN_QUERY_LENGTH || !isPmFilesOpen()) return emptyResponse(query, type, limit);
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        // The headroom covers a row that vanishes between the match and its read.
        const found = await match(db, ctx, v, query, limit * 3);
        if (found.matches.length === 0) return emptyResponse(query, type, limit, found.bounded);
        const [rows, names] = await Promise.all([
            owners(db, ctx, v, found.matches.map((m) => m.ownerId)),
            AttachmentSearchVectorRepository.names(db, ctx, found.matches.map((m) => m.attachmentId)),
        ]);
        const nameById = new Map(names.map((n) => [n.id, n.fileName] as const));
        const hits: SearchHit[] = found.matches.flatMap((m) => {
            const row = rows.get(m.ownerId);
            const name = nameById.get(m.attachmentId);
            if (!row || name === undefined) return [];
            return [{ type, id: m.ownerId, ...row, score: computeContentScore(m.rank, type), matchedIn: 'attachment' as const, snippet: buildSnippet(name, query) }];
        });
        const { kept, perTypeCounts, truncated } = capPerType(sortHits(hits), limit, [type]);
        return { hits: kept, meta: { query, perTypeCounts, truncated, perTypeLimit: limit, contentMatchesBounded: found.bounded } };
    });
}

/** Work items by the name of a listed attachment, their own or a comment's. */
export async function searchFiles(ctx: RequestContext, rawQuery: string, options: SearchFilesOptions = {}): Promise<SearchResponse> {
    await assertCanReadWorkConfig(ctx);
    return searchNames(ctx, ITEMS, rawQuery, options, mayReadWorkItems(ctx));
}

/** Pages by the name of a listed attachment, their own or a page comment's. */
export async function searchPageFiles(ctx: RequestContext, rawQuery: string, options: SearchFilesOptions = {}): Promise<SearchResponse> {
    await assertCanReadPages(ctx);
    return searchNames(ctx, PAGES, rawQuery, options, true);
}
