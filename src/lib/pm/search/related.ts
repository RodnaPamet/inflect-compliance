/**
 * What the PM module makes of a search by meaning (Islestone module 6.5c): the
 * numbers it searches with, a passage as a search hit, and the one list of what
 * the words found and what is near in meaning.
 *
 * "Related" is not "found". A word search answers for the words it was given; a
 * search by meaning always has a nearest text, however far, and only a number
 * says where it stops being one. So every hit says which of the two it is of,
 * and the pages keep them apart.
 *
 * Pure and client-safe.
 */
import { searchableText } from './configuration';
import { EXACT_MATCH_SCORE } from './rank';
import { buildSnippet } from './snippet';
import type { SearchHit, SearchMatchSource } from './types';

/**
 * How similar a passage must be to count as related: the cosine of
 * `multilingual-e5-small`, the model the deployment runs, whose unrelated texts
 * already stand at about 0.7 to 0.8.
 *
 * READ, NOT GUESSED: the "Read:" line of the similarity report of 27 December 2026
 * (`scripts/rag-eval/similarity.ts`; `docs/ai-architecture/ragas.md`, "The
 * module's own set"), the highest number that keeps 95 in 100 of the passages that
 * answer. It is a loose one: about 30 unrelated records of the company it was read
 * on pass it too, so the order of the hits says more than that they passed.
 * Another model needs another number, and another number is another revision: an
 * evaluation record opens the agents' tool for the floor it was made with, and for
 * no other.
 */
export const MIN_SIMILARITY = 0.77;

/** Records near in meaning that one answer holds. */
export const RELATED_LIMIT = 20;
/** Of those, the most a page shows. */
export const RELATED_SHOWN = 10;

/** One hit, and which of the two searches it is of. */
export interface RelatedHit extends SearchHit {
    foundBy: 'words' | 'meaning' | 'both';
}

export interface RelatedAnswer {
    /** Best first; each work item, project and page once. */
    hits: RelatedHit[];
    meta: {
        /**
         * Whether the texts were searched by meaning. False: the deployment has
         * not opened that search, or it did not answer in time, and the hits are
         * what the words found. It is no error and no "nothing is related".
         */
        byMeaning: boolean;
    };
}

/** A passage near in meaning, as the Platform's search hands it over. */
export interface NearPassage {
    readonly source: string;
    readonly citation: { readonly record: { readonly source: string; readonly id: string }; readonly title: string; readonly label: string | null; readonly href: string };
    readonly similarity: number;
    readonly text: string;
}

/** Where a passage stands in the record it is cited as; a source that is not here is on the record as a comment. */
const OWN_TEXT: Readonly<Record<string, SearchMatchSource>> = { WorkItem: 'description', Page: 'body' };

/**
 * A passage as a hit: where the passage stands, and a line of it. The index
 * puts a record's title before its text (`workItemKnowledgeText`), and the hit
 * has the title already; a passage that is the title alone has no line.
 */
export function nearHit(near: NearPassage, query: string): SearchHit {
    const { record, title, label, href } = near.citation;
    const place = OWN_TEXT[near.source];
    const heading = searchableText(title);
    const text = place && near.text.startsWith(heading) ? near.text.slice(heading.length).trim() : near.text;
    return {
        type: record.source === 'Page' ? 'page' : 'workItem',
        id: record.id,
        title,
        subtitle: label,
        href,
        score: near.similarity,
        matchedIn: text === '' ? 'title' : (place ?? 'comment'),
        snippet: text === '' ? null : buildSnippet(text, query),
    };
}

/** How little a high place in one list is worth beside a place in both (Cormack, Clarke and Büttcher, 2009: 60). */
const RANK_CONSTANT = 60;

/** The one record a hit is of, in any list. */
const hitKey = (hit: { readonly type: string; readonly id: string }): string => `${hit.type}:${hit.id}`;

/** What a list is joined by: a record, and how well its own list thinks of it. */
interface Ranked {
    type: string;
    id: string;
    score: number;
}

/**
 * One list of several, best first, by reciprocal rank: a hit is worth
 * `1 / (60 + its place)` in each list that has it. The lists' own scores are of
 * different kinds (bands, `ts_rank`, a cosine) and are never compared.
 *
 *   - A record in several lists stands once, as the words found it, so it says
 *     where they are.
 *   - An exact title or key stays first: it is what was asked for.
 *   - Between equals, what the words found comes first.
 */
export function joinRelated<H extends Ranked>(words: ReadonlyArray<readonly H[]>, meaning: readonly H[], limit: number): Array<H & Pick<RelatedHit, 'foundBy'>> {
    const joined = new Map<string, H & Pick<RelatedHit, 'foundBy'>>();
    const add = (hits: readonly H[], by: 'words' | 'meaning') =>
        hits.forEach((hit, i) => {
            const worth = 1 / (RANK_CONSTANT + i + 1) + (by === 'words' && hit.score >= EXACT_MATCH_SCORE ? 1 : 0);
            const known = joined.get(hitKey(hit));
            if (!known) joined.set(hitKey(hit), { ...hit, score: worth, foundBy: by });
            else joined.set(hitKey(hit), { ...known, score: known.score + worth, foundBy: known.foundBy === by ? by : 'both' });
        });
    for (const hits of words) add(hits, 'words');
    add(meaning, 'meaning');
    // The sort keeps the order of equals, and the words went in first.
    return [...joined.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}

/** Of an answer, what a page that shows `known` already adds: near in meaning, and nowhere on it yet. */
export function relatedBeside(answer: RelatedAnswer, known: ReadonlyArray<Pick<SearchHit, 'type' | 'id'>>): RelatedHit[] {
    const shown = new Set(known.map(hitKey));
    return answer.hits.filter((h) => h.foundBy !== 'words' && !shown.has(hitKey(h))).slice(0, RELATED_SHOWN);
}
