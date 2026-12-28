/**
 * Pure tests of what the PM module makes of a search by meaning (Islestone
 * module 6.5c): a passage as a hit, the one list of two searches, and what a
 * page adds to the results it has.
 */
import { pageKnowledgeText, workItemKnowledgeText } from '@/lib/pm/search/knowledge';
import { EXACT_MATCH_SCORE } from '@/lib/pm/search/rank';
import { joinRelated, MIN_SIMILARITY, nearHit, relatedBeside, RELATED_SHOWN, type NearPassage, type RelatedAnswer } from '@/lib/pm/search/related';
import type { SearchHit } from '@/lib/pm/search/types';

const hit = (id: string, over: Partial<SearchHit> = {}): SearchHit => ({ type: 'workItem', id, title: id, subtitle: null, href: `/${id}`, score: 10, matchedIn: 'title', snippet: null, ...over });
const order = (hits: readonly SearchHit[]) => hits.map((h) => h.id);

const passage = (source: string, text: string, title = 'Pay twice'): NearPassage => ({
    source,
    citation: { record: { source: source.replace('Comment', ''), id: 'r1' }, title, label: source.startsWith('Page') ? null : 'ONE-1', href: '/r1' },
    similarity: 0.9,
    text,
});

describe('a passage as a hit', () => {
    it.each([
        ['WorkItem', workItemKnowledgeText({ title: 'Pay twice', description: 'Every invoice.' }), 'workItem', 'description', 'Every invoice.'],
        ['Page', pageKnowledgeText({ title: 'Pay twice', plainText: 'Every invoice.' }), 'page', 'body', 'Every invoice.'],
        ['WorkItemComment', 'Pay twice, they said.', 'workItem', 'comment', 'Pay twice, they said.'],
        ['PageComment', 'Pay twice, they said.', 'page', 'comment', 'Pay twice, they said.'],
    ])('of %s says where the text stands, and does not repeat the title the index put before it', (source, text, type, matchedIn, snippet) => {
        expect(nearHit(passage(source, text), 'billing')).toEqual({ type, id: 'r1', title: 'Pay twice', subtitle: source.startsWith('Page') ? null : 'ONE-1', href: '/r1', score: 0.9, matchedIn, snippet });
    });

    it('that is the title alone has no line', () => {
        expect(nearHit(passage('WorkItem', 'Pay twice'), 'billing')).toMatchObject({ matchedIn: 'title', snippet: null });
    });

    it('a later passage of a long text, without the title, is shown from its start', () => {
        const text = `${'A long part of the page. '.repeat(40)}The end.`;
        const { snippet } = nearHit(passage('Page', text), 'billing');
        expect(snippet!.startsWith('A long part')).toBe(true);
        expect(snippet!.length).toBeLessThan(text.length);
    });

    it('a title with a mention in it is stripped as it was indexed', () => {
        const title = 'Ask <@user1> about it';
        expect(nearHit(passage('WorkItem', workItemKnowledgeText({ title, description: 'Every invoice.' }), title), 'x').snippet).toBe('Every invoice.');
    });
});

describe('the one list', () => {
    it('a record in both stands once, before what either found alone at the same place, as the words found it', () => {
        const words = [hit('a'), hit('both', { matchedIn: 'comment', snippet: 'by its words' })];
        const joined = joinRelated([words], [hit('b'), hit('both', { matchedIn: 'body', snippet: 'by its meaning' })], 10);
        expect(order(joined)).toEqual(['both', 'a', 'b']);
        expect(joined.map((h) => h.foundBy)).toEqual(['both', 'words', 'meaning']);
        expect(joined[0]).toMatchObject({ matchedIn: 'comment', snippet: 'by its words' });
    });

    it('an exact title or key stays first, whatever is near', () => {
        const words = [hit('exact', { score: EXACT_MATCH_SCORE }), hit('x'), hit('y')];
        expect(order(joinRelated([words], [hit('y'), hit('x')], 10))[0]).toBe('exact');
    });

    it('an item and a page of one id are two records', () => {
        expect(joinRelated([[hit('same')], [hit('same', { type: 'page' })]], [], 10)).toHaveLength(2);
    });

    it('what was found by words in two lists is still of the words, and the answer is cut to its limit', () => {
        expect(joinRelated([[hit('a')], [hit('a')]], [], 10)[0]!.foundBy).toBe('words');
        expect(joinRelated([[hit('a'), hit('b')]], [hit('c')], 2)).toHaveLength(2);
    });

    it('nothing from nothing', () => {
        expect(joinRelated([], [], 10)).toEqual([]);
    });
});

describe('what a page adds', () => {
    const answer = (...hits: RelatedAnswer['hits']): RelatedAnswer => ({ hits, meta: { byMeaning: true } });

    it('what is near and not on it yet, a few at most', () => {
        const near = Array.from({ length: RELATED_SHOWN + 5 }, (_, i) => ({ ...hit(`n${i}`), foundBy: 'meaning' as const }));
        const shown = relatedBeside(answer({ ...hit('word'), foundBy: 'words' }, ...near), [hit('n0')]);
        expect(shown).toHaveLength(RELATED_SHOWN);
        expect(order(shown)).not.toContain('n0');
        expect(order(shown)).not.toContain('word');
    });
});

it('the floor is the one the similarity report read on 27 December 2026', () => {
    // A person changes it after another reading, and the documents that name it with it.
    expect(MIN_SIMILARITY).toBe(0.77);
});
