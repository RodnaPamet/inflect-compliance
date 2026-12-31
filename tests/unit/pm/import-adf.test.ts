/**
 * Jira's Atlassian Document Format to item text (Islestone module A39c;
 * Islestone's `tests/unit/import/adf.test.ts`, sub-phase 5.5b, same licensor; its
 * owner decision 737): what item text holds is kept node by node, the rest becomes
 * its text, links only with an allowed scheme, mentions as names, and the output
 * bounded by the text's caps.
 */
import { ADF_LIMITS, adfPlainText, adfToItemText } from '@/lib/pm/import/adf';
import { sanitizeItemTextDocument } from '@/lib/pm/item-text-sanitize';

const t = (text: string, marks?: unknown[]) => ({ type: 'text', text, ...(marks ? { marks } : {}) });
const p = (...content: unknown[]) => ({ type: 'paragraph', content });
const doc = (...content: unknown[]) => ({ version: 1, type: 'doc', content });

function convert(input: unknown) {
    const out = adfToItemText(input);
    if (out.document) expect(sanitizeItemTextDocument(out.document)).toMatchObject({ ok: true });
    return out;
}

describe('adfToItemText', () => {
    it('keeps paragraphs, headings (capped at level 3), marks in the schema order and an allowed link', () => {
        const { document, cut } = convert(
            doc(
                { type: 'heading', attrs: { level: 5 }, content: [t('Title')] },
                p(t('bold', [{ type: 'strong' }]), t(' and '), t('both', [{ type: 'em' }, { type: 'link', attrs: { href: 'https://example.com/a' } }, { type: 'underline' }]), t(' and '), t('code', [{ type: 'code' }, { type: 'strong' }])),
            ),
        );
        expect(cut).toBe(false);
        expect(document).toEqual({
            type: 'doc',
            content: [
                { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: 'Title' }] },
                {
                    type: 'paragraph',
                    content: [
                        { type: 'text', text: 'bold', marks: [{ type: 'bold' }] },
                        { type: 'text', text: ' and ' },
                        { type: 'text', text: 'both', marks: [{ type: 'link', attrs: { href: 'https://example.com/a' } }, { type: 'italic' }] },
                        { type: 'text', text: ' and ' },
                        { type: 'text', text: 'code', marks: [{ type: 'code' }] },
                    ],
                },
            ],
        });
    });

    it('drops a link with a scheme pages refuse, keeping its text', () => {
        const { document } = convert(doc(p(t('click', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }]), t(' data', [{ type: 'link', attrs: { href: 'data:text/html,x' } }]))));
        expect(JSON.stringify(document)).not.toMatch(/javascript:|data:text/);
        expect(adfPlainText(doc(p(t('click'))))).toBe('click');
    });

    it('a mention is its name as text (no mention is recorded from imported text), emoji and dates their text', () => {
        const { document } = convert(doc(p(t('Ask '), { type: 'mention', attrs: { id: 'abc', text: '@Ana Ash' } }, t(' '), { type: 'emoji', attrs: { shortName: ':tada:', text: '🎉' } }, t(' by '), { type: 'date', attrs: { timestamp: '1767225600000' } })));
        const text = JSON.stringify(document);
        expect(text).toContain('@Ana Ash');
        expect(text).toContain('🎉');
        expect(text).toContain('2026-01-01');
        expect(text).not.toContain('personMention');
    });

    it('lists keep their items, a list item starting with a paragraph; an ordered list keeps its start', () => {
        const { document } = convert(
            doc({ type: 'orderedList', attrs: { order: 3 }, content: [{ type: 'listItem', content: [p(t('three'))] }, { type: 'listItem', content: [{ type: 'bulletList', content: [{ type: 'listItem', content: [p(t('nested'))] }] }] }] }),
        );
        expect(document!.content[0]).toMatchObject({ type: 'orderedList', attrs: { start: 3 } });
        const second = (document!.content[0] as { content: Array<{ content: Array<{ type: string }> }> }).content[1]!;
        expect(second.content[0]!.type).toBe('paragraph');
        expect(second.content[1]!.type).toBe('bulletList');
    });

    it('a list deeper than five levels is its text as paragraphs', () => {
        let node: unknown = p(t('deepest'));
        for (let i = 0; i < 8; i++) node = { type: 'bulletList', content: [{ type: 'listItem', content: [p(t(`level ${i}`)), node] }] };
        const { document } = convert(doc(node));
        expect(JSON.stringify(document)).toContain('deepest');
    });

    it('panels, expands and layouts are their content; tables a row a paragraph; media their name', () => {
        const { document } = convert(
            doc(
                { type: 'panel', attrs: { panelType: 'warning' }, content: [p(t('careful'))] },
                { type: 'expand', attrs: { title: 'More' }, content: [p(t('hidden'))] },
                { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableHeader', content: [p(t('A'))] }, { type: 'tableCell', content: [p(t('1'))] }] }] },
                { type: 'mediaSingle', content: [{ type: 'media', attrs: { type: 'file', alt: 'plan.pdf' } }] },
                { type: 'codeBlock', attrs: { language: 'ts<script>' }, content: [t('let a = 1;')] },
                { type: 'rule' },
                { type: 'extension', attrs: { extensionKey: 'x' }, content: [t('from an extension')] },
            ),
        );
        const text = JSON.stringify(document);
        for (const s of ['careful', 'More', 'hidden', 'A | 1', '[file: plan.pdf]', 'let a = 1;', 'horizontalRule', 'from an extension']) expect(text).toContain(s);
        expect(text).toContain('"language":"tsscript"');
    });

    it('control characters never reach item text', () => {
        const { document } = convert(doc(p(t('a\u0000b\u0007c\u2028d'))));
        expect(JSON.stringify(document)).toContain('"abcd"');
    });

    it('nothing readable is null: not a document, an empty one, only whitespace', () => {
        expect(adfToItemText(null).document).toBeNull();
        expect(adfToItemText('plain').document).toBeNull();
        expect(adfToItemText({ type: 'paragraph' }).document).toBeNull();
        expect(adfToItemText(doc()).document).toBeNull();
        expect(adfToItemText(doc(p(t('   ')))).document).toBeNull();
    });

    it('cuts the text at 30,000 characters and 2,000 lines, and says so', () => {
        const long = convert(doc(...Array.from({ length: 40 }, () => p(t('x'.repeat(1_000))))));
        expect(long.cut).toBe(true);
        expect(adfPlainText(long.document, 100_000).replace(/\s/g, '').length).toBeLessThanOrEqual(ADF_LIMITS.maxTextChars);
        const many = convert(doc(...Array.from({ length: 2_500 }, (_, i) => p(t(`l${i}`)))));
        expect(many.cut).toBe(true);
        expect(many.document!.content.length).toBeLessThanOrEqual(ADF_LIMITS.maxLines);
        const code = convert(doc({ type: 'codeBlock', content: [t(Array.from({ length: 3_000 }, (_, i) => `line ${i}`).join('\n'))] }));
        expect(code.cut).toBe(true);
        const block = code.document!.content[0] as { content: Array<{ text: string }> };
        expect(block.content[0]!.text.split('\n')).toHaveLength(ADF_LIMITS.maxLines);
    });

    it('a document nested far deeper than item text allows converts within its depth', () => {
        let node: unknown = p(t('core'));
        for (let i = 0; i < 200; i++) node = { type: 'blockquote', content: [node] };
        expect(() => convert(doc(node))).not.toThrow();
    });
});

describe('adfPlainText', () => {
    it('reads a document as one line, cut to its bound', () => {
        expect(adfPlainText(doc(p(t('one')), p(t('two'))))).toBe('one two');
        expect(adfPlainText(doc(p(t('abcdef'))), 3)).toBe('abc');
        expect(adfPlainText(42)).toBe('');
    });
});
