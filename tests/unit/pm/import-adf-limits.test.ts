/**
 * Jira text past what item text may hold: each kind of block stops where the
 * budget ends, the result says it was cut, and what is kept is still a document
 * the module's sanitiser accepts. And the parts of a Jira document that carry
 * less than they should. `import-adf.test.ts` holds the ordinary conversion.
 */
import { ADF_LIMITS, adfPlainText, adfToItemText } from '@/lib/pm/import/adf';
import type { ItemTextNode } from '@/lib/pm/item-text';
import { sanitizeItemTextDocument } from '@/lib/pm/item-text-sanitize';

type Json = Record<string, unknown>;
const t = (text: string, marks?: unknown[]): Json => ({ type: 'text', text, ...(marks ? { marks } : {}) });
const node = (type: string, ...content: unknown[]): Json => ({ type, content });
const p = (...content: unknown[]) => node('paragraph', ...content);
const br: Json = { type: 'hardBreak' };
const times = (n: number, one: Json): Json[] => Array.from({ length: n }, () => one);

function convert(...content: unknown[]) {
    const out = adfToItemText({ version: 1, type: 'doc', content });
    if (out.document) expect(sanitizeItemTextDocument(out.document)).toMatchObject({ ok: true });
    return { cut: out.cut, blocks: out.document?.content ?? [] };
}
const typesOf = (blocks: ItemTextNode[]) => blocks.map((b) => b.type);
/** Text that uses up the last line but `left`. */
const linesLeft = (left: number) => ({ type: 'codeBlock', content: [t('x\n'.repeat(ADF_LIMITS.maxLines - left - 1))] });

describe('a document past the last line', () => {
    it('keeps what stands on the lines there are, and says it was cut', () => {
        const { cut, blocks } = convert(linesLeft(2), p(t('a')), p(t('b')), p(t('c')));
        expect(cut).toBe(true);
        expect(blocks.slice(1)).toEqual([p(t('a')), p(t('b'))]);
    });

    it.each([
        ['a paragraph', p(t('late'))],
        ['a heading', { type: 'heading', attrs: { level: 1 }, content: [t('late')] }],
        ['a rule', { type: 'rule' }],
        ['a quote', node('blockquote', p(t('late')))],
        ['a list', node('bulletList', node('listItem', p(t('late'))), node('listItem', p(t('later'))))],
        ['a task list', node('taskList', node('taskItem', t('late')), node('taskItem', t('later')))],
        ['a table', node('table', node('tableRow', node('tableCell', p(t('late')))), node('tableRow', node('tableCell', p(t('later')))))],
        ['an expand', { type: 'expand', attrs: { title: 'late' }, content: [] }],
        ['a card', { type: 'blockCard', attrs: { url: 'https://late.example' } }],
        ['a picture', node('mediaSingle', { type: 'media', attrs: { alt: 'late' } })],
        ['a code block', { type: 'codeBlock', content: [t('late')] }],
    ])('leaves out %s and what follows it', (_what, block) => {
        const { cut, blocks } = convert(linesLeft(0), block, p(t('after')));
        expect(cut).toBe(true);
        expect(typesOf(blocks)).toEqual(['codeBlock']);
        // With a line to spare it is kept.
        expect(convert(linesLeft(1), block).blocks).toHaveLength(2);
    });

    it('breaks a paragraph’s lines off where they end', () => {
        const { cut, blocks } = convert(linesLeft(3), p(t('a'), br, t('b'), br, t('c'), br, t('d'), br, t('e')));
        expect(cut).toBe(true);
        // The breaks took the last three lines, so the paragraph itself has none left to stand on.
        expect(typesOf(blocks)).toEqual(['codeBlock']);
    });

    it('keeps the list items that fit', () => {
        const items = times(3, node('listItem', p(t('item'))));
        const { cut, blocks } = convert(linesLeft(2), node('bulletList', ...items));
        expect(cut).toBe(true);
        expect(blocks[1]).toMatchObject({ type: 'bulletList' });
        expect(blocks[1]!.content).toHaveLength(2);
    });
});

describe('a document past the last character', () => {
    it('keeps the text that fits and nothing after it', () => {
        const { cut, blocks } = convert(p(t('a'.repeat(ADF_LIMITS.maxTextChars - 1))), p(t('bcd'), t('e')), p(t('f')));
        expect(cut).toBe(true);
        expect(blocks).toHaveLength(2);
        expect(blocks[1]).toEqual({ type: 'paragraph', content: [{ type: 'text', text: 'b' }] });
    });

    it('keeps no more structure than item text takes: many small marks are cut before the text is', () => {
        const { cut, blocks } = convert(...times(1_500, node('blockquote', p(t('a', [{ type: 'strong' }, { type: 'em' }])))));
        expect(cut).toBe(true);
        expect(blocks.length).toBeGreaterThan(300);
        expect(blocks.length).toBeLessThan(1_500);
        expect(new Set(typesOf(blocks))).toEqual(new Set(['blockquote']));
    });
});

describe('a list nested deeper than item text shows', () => {
    it('is its items’ text as paragraphs, an item with none left out', () => {
        let inner = node('bulletList', node('listItem', p(t('deepest'))), node('listItem'));
        for (let i = 0; i < ADF_LIMITS.maxListDepth; i += 1) inner = node('bulletList', node('listItem', p(t(`level ${i}`)), inner));
        const { cut, blocks } = convert(inner);
        expect(cut).toBe(false);
        let at: ItemTextNode = blocks[0]!;
        for (let i = 1; i < ADF_LIMITS.maxListDepth; i += 1) at = at.content![0]!.content![1]!;
        expect(at.type).toBe('bulletList');
        expect(at.content![0]!.content).toEqual([
            { type: 'paragraph', content: [{ type: 'text', text: 'level 0' }] },
            { type: 'paragraph', content: [{ type: 'text', text: 'deepest' }] },
        ]);
    });
});

describe('a part that carries less than it should', () => {
    it('leaves the text of a link with no address, and of a card with one that may not be linked', () => {
        expect(convert(p(t('here', [{ type: 'link' }]))).blocks).toEqual([p(t('here'))]);
        expect(convert({ type: 'blockCard', attrs: { url: 'ftp://files.example/a' } }).blocks).toEqual([p(t('ftp://files.example/a'))]);
        expect(convert({ type: 'blockCard' }, { type: 'embedCard', attrs: { url: ' ' } }).blocks).toEqual([]);
    });

    it('writes an expand’s title in bold before its content, and only its content without one', () => {
        expect(convert({ type: 'expand', attrs: { title: 'More' }, content: [p(t('body'))] }).blocks).toEqual([p(t('More', [{ type: 'bold' }])), p(t('body'))]);
        expect(convert({ type: 'nestedExpand', content: [p(t('body'))] }).blocks).toEqual([p(t('body'))]);
        expect(convert({ type: 'expand', attrs: { title: '\u0000' }, content: [p(t('body'))] }).blocks).toEqual([p(t('body'))]);
    });

    it('takes a level that is none as the first', () => {
        const heading = (attrs?: Json) => convert({ ...node('heading', t('A')), ...(attrs ? { attrs } : {}) }).blocks[0]!.attrs;
        expect(heading()).toEqual({ level: 1 });
        expect(heading({ level: 'two' })).toEqual({ level: 1 });
        expect(heading({ level: 0 })).toEqual({ level: 1 });
        expect(heading({ level: 2 })).toEqual({ level: 2 });
    });

    it('reads an unknown inline node as its text, and nothing past 64 levels', () => {
        const nested = (levels: number) => {
            let inner = t('buried');
            for (let i = 0; i < levels; i += 1) inner = node('wrapper', inner);
            return inner;
        };
        expect(convert(p(t('a '), nested(3))).blocks).toEqual([p(t('a '), t('buried'))]);
        expect(convert(p(t('a '), nested(ADF_LIMITS.maxInputDepth + 6))).blocks).toEqual([p(t('a '))]);
        expect(adfPlainText(nested(ADF_LIMITS.maxInputDepth))).toBe('buried');
        expect(adfPlainText(nested(ADF_LIMITS.maxInputDepth + 1))).toBe('');
    });
});
