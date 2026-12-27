/**
 * What looks like an intake request (roadmap 7.2a): up to five work items and
 * other open requests, each with why, so that a person who triages can merge a
 * duplicate instead of making the item twice. No model is asked.
 *
 *   - **By words**, always: the newest open requests the person sees, and the
 *     work items the module's text search finds for the request's most telling
 *     words. Both are then judged by one measure
 *     (`@/app-layer/domain/pm/intake-similar`).
 *   - **By meaning**, the work items alone, and only where the deployment opened
 *     that search (6.5c). A request is in no index, so its text is the question.
 *     Closed, slow or failing, it adds nothing, and the words' answer stands.
 *   - **Only what it could be merged into**: a live item, or a new or snoozed
 *     request. What a decided request became is found as the item it became.
 *   - **As the person who asks**: who may not triage is refused, a request they
 *     do not see is a 404, and items are left out for whoever may not read them.
 *   - **The text is from outside.** It is compared and nothing else: letters and
 *     digits of it reach the text search, word by word, none of it is stored,
 *     and none of it is in a log line.
 *   - **What it costs** is bounded: `REQUESTS_COMPARED` requests, two searches
 *     of the module's indexes, `ITEMS_COMPARED` descriptions, the start of each
 *     text, and one search by meaning (its own bounds: `related.ts`).
 */
import { OPEN_STATUSES, type StoredAnswer } from '@/app-layer/domain/pm/intake';
import { similarByWords, wordsQuery, wordsToStem, type ComparedText, type SimilarText, type Stems } from '@/app-layer/domain/pm/intake-similar';
import { formatKey } from '@/app-layer/domain/pm/work-item-key';
import { assertCanTriageIntake } from '@/app-layer/policies/pm/intake';
import { visibleProjects, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { mayReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { IntakeRepository, type IntakeRequestTextRow } from '@/app-layer/repositories/pm/IntakeRepository';
import { SearchVectorRepository } from '@/app-layer/repositories/pm/SearchVectorRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import type { KnowledgeIndexDeps } from '@/app-layer/usecases/module-knowledge';
import type { PrismaTx } from '@/lib/db-context';
import { notFound } from '@/lib/errors/types';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { SIMILAR_SHOWN, type SimilarRecords, type SimilarToRequest } from '@/lib/pm/intake/types';
import { workItemKnowledgeText } from '@/lib/pm/search/knowledge';
import { joinRelated } from '@/lib/pm/search/related';

import { readStoredAnswers } from './intake-request';
import { workItemsNearInMeaning } from './related';

/** The open requests a request is compared with, the newest first: a queue longer than this has older ones left out. */
export const REQUESTS_COMPARED = 200;
/** The items whose titles are looked at, and of those the ones whose descriptions are read. */
export const ITEM_TITLES_COMPARED = 500;
export const ITEMS_COMPARED = 40;

/** The answers a person wrote in their own words. A choice from a list is the same for everybody who chose it. */
const WRITTEN: ReadonlySet<StoredAnswer['kind']> = new Set(['SHORT_TEXT', 'LONG_TEXT']);

/** What a request says: its title, and its text with what was written into its form's fields. */
function textOf(r: Pick<IntakeRequestTextRow, 'title' | 'requestBody' | 'answersJson'>): ComparedText {
    const written = readStoredAnswers(r.answersJson).flatMap((a) => (WRITTEN.has(a.kind) && typeof a.value === 'string' ? [a.value] : []));
    return { title: r.title, text: [r.requestBody ?? '', ...written].filter((t) => t !== '').join('\n\n') || null };
}

/** The stems of the words of `texts` that `known` has not, beside those it has. */
async function stemsFor(db: PrismaTx, texts: readonly ComparedText[], known: Stems = new Map()): Promise<Stems> {
    const missing = wordsToStem(texts).filter((w) => !known.has(w));
    return new Map([...known, ...(await SearchVectorRepository.stemsOf(db, missing))]);
}

interface Hit {
    type: SimilarToRequest['type'];
    id: string;
    score: number;
    words: string[];
}

/**
 * The work items worth comparing: those whose title, description or a comment
 * holds two of the request's telling words. The text search puts descriptions in
 * an order of its own and titles in none, so the titles are judged first and
 * only the likeliest items' descriptions are read.
 */
async function itemsToCompare(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, question: ComparedText, requests: readonly ComparedText[], stems: Stems): Promise<Array<ComparedText & { id: string }>> {
    const query = wordsQuery(question, requests, stems);
    if (query === '') return [];
    const [titled, contents] = await Promise.all([
        WorkItemRepository.titleFullTextIds(db, ctx, v, query, ITEM_TITLES_COMPARED),
        SearchVectorRepository.matchItems(db, ctx, v, query, ITEMS_COMPARED / 2),
    ]);
    const inText = contents.matches.map((m) => m.workItemId);
    const items = (await WorkItemRepository.findSearchRows(db, ctx, v, [...new Set([...inText, ...titled])])).map(({ id, title }) => ({ id, title, text: null }));
    const byTitle = similarByWords(question, items, await stemsFor(db, items, stems), 0).map((s) => items[s.index]!.id);
    const chosen = new Set([...inText, ...byTitle].slice(0, ITEMS_COMPARED));
    const { descriptions } = await WorkItemRepository.searchSnippetSources(db, ctx, v, { descriptionItemIds: [...chosen], commentIds: [] });
    return items.filter((i) => chosen.has(i.id)).map((i) => ({ ...i, text: descriptions.get(i.id) ?? null }));
}

export async function findSimilarToRequest(ctx: RequestContext, id: string, deps?: KnowledgeIndexDeps): Promise<SimilarRecords> {
    await assertCanTriageIntake(ctx, id);
    const withItems = mayReadWorkItems(ctx);
    const found = await runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const request = await IntakeRepository.getRequest(db, ctx, v, id);
        if (!request) throw notFound('Request not found');
        if (!OPEN_STATUSES.includes(request.status)) return null;

        const question = textOf(request);
        const open = await IntakeRepository.listOpenTexts(db, ctx, v, id, REQUESTS_COMPARED);
        const requests = open.map((r) => ({ id: r.id, ...textOf(r) }));
        const stems = await stemsFor(db, [question, ...requests]);
        const items = withItems ? await itemsToCompare(db, ctx, v, question, requests, stems) : [];
        const others = [...items, ...requests];
        const alike = similarByWords(question, others, await stemsFor(db, items, stems));
        const hit = ({ index, score, words }: SimilarText): Hit => ({ type: index < items.length ? 'workItem' : 'request', id: others[index]!.id, score, words });
        return { question, open, byWords: alike.map(hit) };
    });
    if (!found) return { hits: [] };

    // Asked after the transaction above: a search by meaning may wait for its model.
    const near = withItems ? ((await workItemsNearInMeaning(ctx, workItemKnowledgeText({ title: found.question.title, description: found.question.text }), SIMILAR_SHOWN, deps)) ?? []) : [];
    const lines = new Map(near.map((n) => [n.id, n.snippet]));
    const hits = joinRelated<Hit>([found.byWords], near.map(({ id: itemId, score }) => ({ type: 'workItem', id: itemId, score, words: [] })), SIMILAR_SHOWN);

    // The items as they are now, read once more as this person: what the two searches found is ids.
    const itemIds = hits.flatMap((h) => (h.type === 'workItem' ? [h.id] : []));
    const items = itemIds.length === 0 ? [] : await runInPmReadContext(ctx, async (db) => WorkItemRepository.refsByIds(db, ctx, await visibleProjects(ctx, db), itemIds));
    return {
        hits: hits.flatMap(({ type, id: hitId, words, foundBy }): SimilarToRequest[] => {
            const why = { words, near: foundBy === 'words' ? null : { line: lines.get(hitId) ?? null } };
            if (type === 'workItem') {
                const item = items.find((i) => i.id === hitId);
                return item ? [{ type, id: hitId, title: item.title, key: formatKey(item.project.keyPrefix, item.number), stateName: item.state.name, ...why }] : [];
            }
            const r = found.open.find((o) => o.id === hitId);
            return r ? [{ type, id: hitId, title: r.title, projectId: r.projectId, status: r.status, createdAt: r.createdAt.toISOString(), ...why }] : [];
        }),
    };
}
