/**
 * What the PM module's search by meaning is built from (Islestone module
 * 6.5b1): the text of each source, cut by the Platform's own chunker, and which
 * comments are too short to have one. And when a source is tried again, and at
 * what hours the index runs on (6.5b2).
 */
import { chunkParagraphs, PARAGRAPH_CHUNKER_REVISION } from '@/lib/knowledge/paragraph-chunker';
import { MAX_VECTORISED_LENGTH } from '@/lib/pm/search/configuration';
import {
    commentKnowledgeText,
    isIndexingNight,
    KNOWLEDGE_REVISION,
    MIN_COMMENT_WORDS,
    nextIndexTry,
    pageKnowledgeText,
    workItemKnowledgeText,
} from '@/lib/pm/search/knowledge';
import { searchWords } from '@/lib/pm/search/words';

describe('words, as the search counts them', () => {
    it.each<[string, string[]]>([
        ['', []],
        ['  \n\t ', []],
        ['One, two; three!', ['One', 'two', 'three']],
        ['Не става, провери пак', ['Не', 'става', 'провери', 'пак']],
        ['a b 7 is it', ['is', 'it']],
        ['HBR-12 v2.0', ['HBR', '12', 'v2']],
        ['👍 🎉 !!!', []],
        ['<script>alert(1)</script>', ['script', 'alert', 'script']],
    ])('%j', (text, words) => {
        expect(searchWords(text)).toEqual(words);
    });
});

describe('a work item', () => {
    it('is its title, then its description, as paragraphs', () => {
        expect(workItemKnowledgeText({ title: 'People cannot sign in', description: 'The link expired.\n\nSince Monday.' })).toBe(
            'People cannot sign in\n\nThe link expired.\n\nSince Monday.',
        );
    });

    it('without a description is its title alone', () => {
        expect(workItemKnowledgeText({ title: 'People cannot sign in', description: null })).toBe('People cannot sign in');
        expect(workItemKnowledgeText({ title: 'People cannot sign in', description: ' <@cuser1> ' })).toBe('People cannot sign in');
    });

    it('names nobody it mentions', () => {
        expect(workItemKnowledgeText({ title: 'Ask', description: 'Ask <@cuser123> or <@agent:cagent9> about it' })).not.toMatch(/cuser123|cagent9/);
    });

    it('is cut off where full text is, title kept', () => {
        const text = workItemKnowledgeText({ title: 'Long', description: 'word '.repeat(MAX_VECTORISED_LENGTH) });
        expect(text.startsWith('Long\n\nword')).toBe(true);
        expect(text.length).toBeLessThanOrEqual(MAX_VECTORISED_LENGTH + 'Long\n\n'.length);
    });
});

describe('a page', () => {
    it('has a paragraph for every line, since its projection has no blank lines', () => {
        expect(pageKnowledgeText({ title: 'Runbook', plainText: 'Ask for the address.\nSend the mail.\n\n  \nDone.' })).toBe('Runbook\n\nAsk for the address.\n\nSend the mail.\n\nDone.');
    });

    it('so a long body is cut between its blocks and not inside one', () => {
        const block = (i: number) => `Block ${i} ${'says something of its own '.repeat(30)}`.trim();
        const plainText = [0, 1, 2].map(block).join('\n');
        expect(chunkParagraphs(pageKnowledgeText({ title: 'Runbook', plainText })).map((c) => c.text)).toEqual([`Runbook\n\n${block(0)}`, block(1), block(2)]);
    });

    it('never written in is its title alone', () => {
        expect(pageKnowledgeText({ title: 'Runbook', plainText: null })).toBe('Runbook');
        expect(pageKnowledgeText({ title: 'Runbook', plainText: '' })).toBe('Runbook');
    });
});

describe('a comment', () => {
    it.each<[string, boolean]>([
        ['', false],
        ['Done, thanks!', false],
        ['Готово, благодаря много', false],
        ['one two three', false],
        ['one two three four', true],
        ['Линкът изтича след час', true],
        ['👍 👍 👍 👍 👍', false],
        ['<@cuser1> <@cuser2> <@cuser3> look here', false],
    ])('%j has a passage: %s', (body, indexed) => {
        expect(commentKnowledgeText(body) !== '').toBe(indexed);
        expect(MIN_COMMENT_WORDS).toBe(4);
    });
});

it('the revision names the chunker, so its next revision makes every source stale', () => {
    expect(KNOWLEDGE_REVISION).toBe(`${PARAGRAPH_CHUNKER_REVISION}+1`);
});

describe('a source that could not be indexed', () => {
    const now = new Date('2027-03-01T12:00:00.000Z');
    const minutes = (failures: number) => (nextIndexTry(failures, now).getTime() - now.getTime()) / 60_000;

    it('waits a quarter of an hour, then twice as long after each further failure, and never more than a day', () => {
        expect([0, 1, 2, 3, 6].map(minutes)).toEqual([15, 30, 60, 120, 960]);
        expect([7, 8, 31, 5_000].map(minutes)).toEqual([1_440, 1_440, 1_440, 1_440]);
    });
});

describe('the hours the index runs on', () => {
    it.each<[string, string, boolean]>([
        ['2027-01-15T19:59:59Z', 'Europe/Sofia', false],
        ['2027-01-15T20:00:00Z', 'Europe/Sofia', true],
        ['2027-01-15T22:00:00Z', 'Europe/Sofia', true],
        ['2027-01-16T03:59:59Z', 'Europe/Sofia', true],
        ['2027-01-16T04:00:00Z', 'Europe/Sofia', false],
        // Summer time: an hour earlier in UTC.
        ['2027-07-15T19:00:00Z', 'Europe/Sofia', true],
        ['2027-07-16T03:00:00Z', 'Europe/Sofia', false],
        ['2027-01-15T20:00:00Z', 'UTC', false],
        ['2027-01-15T00:00:00Z', 'UTC', true],
    ])('%s in %s: %s', (at, timeZone, night) => {
        expect(isIndexingNight(new Date(at), timeZone)).toBe(night);
    });
});
