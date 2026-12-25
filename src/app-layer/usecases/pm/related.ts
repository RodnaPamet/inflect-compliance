/**
 * What is related in meaning (Islestone module 6.5c): to a query, joined with
 * what its words find, and to a work item.
 *
 *   - **The Platform searches** (`searchModuleKnowledge`): it embeds the query,
 *     asks the store, and shows a passage only where the module's own `cite`
 *     answers for its record now, from the text the record has now.
 *   - **The module narrows it**: the caller's live, unarchived projects, and the
 *     workspace's own pages for whoever may read pages. So a key limited to one
 *     project does not lose its places to projects it cannot see. A guest names
 *     none, and nothing is searched.
 *   - **It never takes away what the words found.** Closed, slow, missing or
 *     failing, the search by meaning adds nothing, `byMeaning` says so, and the
 *     answer is the word search's. Nothing waits for it but its own answer: the
 *     search page shows the words' hits first and asks for these after.
 *   - **Not searched by meaning**: projects, which have no text here, and the
 *     names of files. The palette asks as a person types, so it does not ask
 *     this at all.
 *   - **The query is in no log line**, as with `searchWorkspace`.
 */
import { mayReadPages } from '@/app-layer/policies/pm/page';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanReadWorkConfig } from '@/app-layer/policies/pm/work-config';
import { assertCanReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { KnowledgeTextRepository } from '@/app-layer/repositories/pm/KnowledgeTextRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import type { KnowledgeIndexDeps } from '@/app-layer/usecases/module-knowledge';
import { MAX_MODULE_SCOPES, searchModuleKnowledge, type ModuleSearchInput } from '@/app-layer/usecases/module-knowledge-search';
import { failureCode } from '@/lib/errors/failure-code';
import { notFound } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { workItemKnowledgeText } from '@/lib/pm/search/knowledge';
import { isPmKnowledgeOpen } from '@/lib/pm/search/knowledge-config';
import { normaliseSearchQuery } from '@/lib/pm/search/query';
import { joinRelated, MIN_SIMILARITY, nearHit, RELATED_LIMIT, RELATED_SHOWN, type RelatedAnswer } from '@/lib/pm/search/related';
import type { SearchHit } from '@/lib/pm/search/types';

import { searchPages } from './page-search';
import { searchWorkspace } from './search';

/** The projects a search by meaning may name for this caller: live, unarchived, and as many as one search takes. */
export function searchableProjects(ctx: RequestContext): Promise<string[]> {
    return runInPmReadContext(ctx, async (db) => ProjectRepository.searchableIds(db, ctx, await visibleProjects(ctx, db), MAX_MODULE_SCOPES));
}

/** The sources on work items, the item itself and its comments: all a key, an agent or an intake request is answered from. */
export const ITEM_SOURCES: readonly string[] = ['WorkItem', 'WorkItemComment'];

/** The records near `query` in meaning, or null where that was not searched: closed, or no answer. */
async function nearInMeaning(
    ctx: RequestContext,
    query: string,
    of: Pick<ModuleSearchInput, 'limit' | 'except' | 'only'> & { unscoped?: false },
    deps?: KnowledgeIndexDeps,
): Promise<SearchHit[] | null> {
    if (!isPmKnowledgeOpen()) return null;
    try {
        const scopes = await searchableProjects(ctx);
        const found = await searchModuleKnowledge(ctx, { module: 'PM', query, scopes, unscoped: mayReadPages(ctx), minSimilarity: MIN_SIMILARITY, ...of }, deps);
        return found.answered ? found.passages.map((p) => nearHit(p, query)) : null;
    } catch (err) {
        // Whatever it was, the words' answer stands without this one.
        const error = failureCode(err);
        logger.warn('pm_related.failed', { component: 'pm-search', tenantId: ctx.tenantId, error });
        return null;
    }
}

export interface FindRelatedOptions {
    /** Leave the word search out, for a page that shows its hits already. */
    only?: 'meaning';
}

/** What a query finds by its words and by its meaning, as one list: best first, each record once. */
export async function findRelated(ctx: RequestContext, rawQuery: string, options: FindRelatedOptions = {}, deps?: KnowledgeIndexDeps): Promise<RelatedAnswer> {
    await assertCanReadWorkConfig(ctx);
    const query = normaliseSearchQuery(rawQuery);
    if (query === '') return { hits: [], meta: { byMeaning: false } };
    const words = options.only !== 'meaning';
    const perType = { perTypeLimit: RELATED_LIMIT };
    const [workspace, pages, near] = await Promise.all([
        words ? searchWorkspace(ctx, query, perType) : null,
        words && mayReadPages(ctx) ? searchPages(ctx, query, perType) : null,
        nearInMeaning(ctx, query, { limit: RELATED_LIMIT }, deps),
    ]);
    return { hits: joinRelated([workspace?.hits ?? [], pages?.hits ?? []], near ?? [], RELATED_LIMIT), meta: { byMeaning: near !== null } };
}

/**
 * The work items and pages near an item in meaning, without the item itself:
 * its title and the start of its description are the query. By meaning alone,
 * since a title's words together find little but the item. An item the caller
 * cannot see is a 404, and one of an archived project may be asked about, as it
 * may be read.
 */
export async function findRelatedToWorkItem(ctx: RequestContext, id: string, deps?: KnowledgeIndexDeps): Promise<RelatedAnswer> {
    await assertCanReadWorkItems(ctx, id);
    const text = await runInPmReadContext(ctx, async (db) => {
        if (!(await WorkItemRepository.findVisible(db, ctx, await visibleProjects(ctx, db), id))) throw notFound('Work item not found');
        const [item] = await KnowledgeTextRepository.workItems(db, ctx, [id]);
        return item ? workItemKnowledgeText(item) : '';
    });
    const near = await nearInMeaning(ctx, text, { limit: RELATED_SHOWN, except: { source: 'WorkItem', id } }, deps);
    return { hits: joinRelated([], near ?? [], RELATED_SHOWN), meta: { byMeaning: near !== null } };
}

/** The work items near `query` in meaning, no page among them; null where that was not searched. For a caller who may read work items. */
export const workItemsNearInMeaning = (ctx: RequestContext, query: string, limit: number, deps?: KnowledgeIndexDeps): Promise<SearchHit[] | null> =>
    nearInMeaning(ctx, query, { limit, only: ITEM_SOURCES, unscoped: false }, deps);
