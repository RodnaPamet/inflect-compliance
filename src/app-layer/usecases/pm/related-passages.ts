/**
 * The passages near a question in meaning, for a model to answer from
 * (Islestone module 6.5d): what `pm_find_related` calls. `./related.ts` is the
 * same search for a person's pages.
 *
 *   - **By meaning alone.** `pm_search` finds words. A model that got both as
 *     one list could not tell which it reads, and the evaluation record that
 *     opens the tool vouches for this search only.
 *   - **Passages, not records.** An item's own text and a comment on it may both
 *     be near, and both are handed over (`searchModuleKnowledge`, `forTool`).
 *   - **It never fails silently.** Not searched is `available: false` with its
 *     reason, never an empty list, which would read as "nothing is related".
 *   - **What the caller sees, and pages only for a person who asks the
 *     assistant** (`mayReadPagesByTool`). A key and an agent session are held to
 *     their projects by `visibleProjects`, as in every read of the module.
 *   - **The passage is people's text**, plain, and cut from the record as it is
 *     now. It reaches a model only through the tool funnel, which marks it as
 *     untrusted and scans it.
 */
import { mayReadPagesByTool } from '@/app-layer/policies/pm/page';
import { assertCanReadWorkItems } from '@/app-layer/policies/pm/work-item';
import type { RequestContext } from '@/app-layer/types';
import type { KnowledgeIndexDeps } from '@/app-layer/usecases/module-knowledge';
import { searchModuleKnowledge, type ModulePassage, type ModuleSearchUnanswered } from '@/app-layer/usecases/module-knowledge-search';
import { MIN_SIMILARITY } from '@/lib/pm/search/related';
import { relatedToolSearchLimited } from '@/lib/pm/search/tool-limit';

import { searchableProjects } from './related';

/** Passages when the caller names no number, and the most it may ask for: each is up to 1,200 characters of a model's context. */
export const PASSAGES_DEFAULT = 5;
export const PASSAGES_MAX = 20;

/** The sources on work items: all that a key, an agent or a run may be answered from. */
const ITEM_SOURCES = ['WorkItem', 'WorkItemComment'];

/** One passage and what it is of. The four names it shares with `search_knowledge`'s hit mean the same there. */
export interface RelatedPassage {
    type: 'workItem' | 'page';
    /** The work item or the page: for a comment, what it is on. */
    id: string;
    /** The item's key, such as `ENG-12`; a page has none. */
    key: string | null;
    title: string;
    /** `WorkItem` (its title and description), `WorkItemComment`, `Page` or `PageComment`. */
    sourceModel: string;
    /** The text's own record: the comment's id where it is a comment. */
    sourceId: string;
    chunkIndex: number;
    /** Cosine similarity, rounded to four places. */
    score: number;
    /** Written by the workspace's people: untrusted. */
    text: string;
}

export type RelatedPassages =
    | { available: true; hits: RelatedPassage[] }
    | { available: false; reason: ModuleSearchUnanswered | 'TOO_MANY_SEARCHES' };

const passage = ({ citation, source, id, part, similarity, text }: ModulePassage): RelatedPassage => ({
    type: citation.record.source === 'Page' ? 'page' : 'workItem',
    id: citation.record.id,
    key: citation.label,
    title: citation.title,
    sourceModel: source,
    sourceId: id,
    chunkIndex: part,
    score: Math.round(similarity * 10_000) / 10_000,
    text,
});

export async function findRelatedPassages(
    ctx: RequestContext,
    input: { query: string; limit?: number },
    caller: { readonly askedInAssistant?: true } = {},
    deps?: KnowledgeIndexDeps,
): Promise<RelatedPassages> {
    await assertCanReadWorkItems(ctx);
    if (relatedToolSearchLimited(ctx)) return { available: false, reason: 'TOO_MANY_SEARCHES' };
    const pages = mayReadPagesByTool(ctx, caller);
    const found = await searchModuleKnowledge(
        ctx,
        {
            module: 'PM',
            query: input.query,
            scopes: await searchableProjects(ctx),
            unscoped: pages,
            ...(pages ? {} : { only: ITEM_SOURCES }),
            limit: Math.min(Math.max(1, input.limit ?? PASSAGES_DEFAULT), PASSAGES_MAX),
            minSimilarity: MIN_SIMILARITY,
            forTool: true,
        },
        deps,
    );
    return found.answered ? { available: true, hits: found.passages.map(passage) } : { available: false, reason: found.reason };
}
