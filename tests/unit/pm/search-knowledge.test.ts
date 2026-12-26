/**
 * What the PM module's search by meaning is built from (Islestone module
 * 6.5b1): the text of each source, cut by the Platform's own chunker, and which
 * comments are too short to have one.
 */
import { chunkParagraphs, PARAGRAPH_CHUNKER_REVISION } from '@/lib/knowledge/paragraph-chunker';
import { MAX_VECTORISED_LENGTH } from '@/lib/pm/search/configuration';
import { commentKnowledgeText, KNOWLEDGE_REVISION, MIN_COMMENT_WORDS, pageKnowledgeText, workItemKnowledgeText } from '@/lib/pm/search/knowledge';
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
