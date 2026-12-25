/**
 * A PM page as Markdown (Islestone module A27a; Islestone's
 * `tests/unit/pages/export.test.ts`, sub-phase 4.1e, same licensor; its owner
 * decisions 350, 351 and 365): every node of the page schema written, text
 * escaped so it never becomes syntax, links only on allowed targets, and
 * references only as the caller resolved them.
 */
import { escapeMarkdownText, markdownHref, pageToMarkdown, pageToReadingText, referenceIdsOf, type PageJsonNode, type PageReferenceResolver } from '@/lib/pm/pages/markdown';

const text = (t: string, marks?: PageJsonNode['marks']): PageJsonNode => ({ type: 'text', text: t, ...(marks ? { marks } : {}) });
const para = (...content: PageJsonNode[]): PageJsonNode => ({ type: 'paragraph', content });
const doc = (...content: PageJsonNode[]): PageJsonNode => ({ type: 'doc', content });

const labels = { tones: { info: 'Information', success: 'Success', warning: 'Warning', danger: 'Danger' }, noAccess: 'No access', unknownPerson: 'Unknown person', image: 'Image' };
const refs: PageReferenceResolver = {
    item: (id) => (id === 'w1' ? { key: 'ISL-1', href: '/t/acme/pm/work-items/ISL-1' } : null),
    page: (id) => (id === 'p1' ? { title: 'Plan [draft]', href: '/t/acme/pm/pages/p1' } : null),
    person: (id) => (id === 'u1' ? 'Ann <A>' : null),
};

describe('a page as Markdown', () => {
    it('leads with the title and escapes text so it never becomes syntax', () => {
        const md = pageToMarkdown(doc(para(text('# not a heading *x* <b>&amp; [l](x) | ~'))), refs, labels, 'Title *1*');
        expect(md.startsWith('# Title \\*1\\*\n\n')).toBe(true);
        expect(md).toContain('\\# not a heading \\*x\\* \\<b\\>\\&amp; \\[l\\](x) \\| \\~');
        expect(escapeMarkdownText('a_b`c')).toBe('a\\_b\\`c');
        // A line that would start a list or an ordered list does not.
        expect(pageToMarkdown(doc(para(text('- one')), para(text('2. two'))), refs, labels)).toBe('\\- one\n\n2\\. two\n');
    });

    it('writes marks, and a link only to an allowed target', () => {
        const md = pageToMarkdown(
            doc(para(text('bold', [{ type: 'bold' }]), text(' '), text('go', [{ type: 'link', attrs: { href: 'https://example.com/a(b)' } }]), text(' '), text('bad', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }]))),
            refs,
            labels,
        );
        expect(md).toBe('**bold** [go](https://example.com/a%28b%29) bad\n');
        expect(markdownHref('javascript:alert(1)')).toBeNull();
        expect(markdownHref('//evil.example')).toBeNull();
        expect(markdownHref('/t/acme/pm/pages/p1')).toBe('/t/acme/pm/pages/p1');
    });

    it('fences code longer than any run of backticks in it', () => {
        const md = pageToMarkdown(doc({ type: 'codeBlock', content: [text('a ```\n<b>')] }, para(text('x ` y', [{ type: 'code' }]))), refs, labels);
        expect(md).toContain('````\na ```\n<b>\n````');
        expect(md).toContain('``x ` y``');
        // A span that starts with a backtick is padded, as CommonMark asks.
        expect(pageToMarkdown(doc(para(text('`a', [{ type: 'code' }]))), refs, labels)).toBe('`` `a ``\n');
    });

    it('writes a reference without an address as its text, which is still no syntax (6.4e)', () => {
        const plain: PageReferenceResolver = { ...refs, item: () => ({ key: 'ISL-1', href: null }), page: () => ({ title: 'Plan [draft](x)', href: null }) };
        const named = para({ type: 'workItemMention', attrs: { id: 'w1' } }, text(' '), { type: 'pageLink', attrs: { id: 'p1' } });
        expect(pageToMarkdown(doc(named), plain, labels)).toBe('ISL-1 Plan \\[draft\\](x)\n');
    });

    it('writes references as the caller resolved them, never an id', () => {
        const md = pageToMarkdown(
            doc(
                para({ type: 'personMention', attrs: { id: 'u1' } }, text(' '), { type: 'personMention', attrs: { id: 'gone' } }, text(' '), { type: 'workItemMention', attrs: { id: 'w1' } }, text(' '), { type: 'pageLink', attrs: { id: 'p1' } }),
                { type: 'workItemEmbed', attrs: { id: 'hidden' } },
            ),
            refs,
            labels,
        );
        expect(md).toContain('@Ann \\<A\\> @Unknown person [ISL-1](/t/acme/pm/work-items/ISL-1) [Plan \\[draft\\]](/t/acme/pm/pages/p1)');
        expect(md).toContain('No access');
        expect(md).not.toMatch(/\bgone\b|\bhidden\b/);
        expect(referenceIdsOf(doc(para({ type: 'personMention', attrs: { id: 'u1' } }, { type: 'workItemMention', attrs: { id: 'w1' } }, { type: 'pageLink', attrs: { id: 'p1' } })))).toEqual({ people: ['u1'], workItems: ['w1'], pages: ['p1'] });
    });

    it('writes the three added blocks (decision 351)', () => {
        const md = pageToMarkdown(
            doc(
                { type: 'heading', attrs: { level: 2, id: 'a' }, content: [text('Scope')] },
                { type: 'heading', attrs: { level: 3, id: 'b' }, content: [text('Detail')] },
                { type: 'tableOfContents' },
                { type: 'callout', attrs: { tone: 'warning' }, content: [para(text('Careful'))] },
                { type: 'details', content: [{ type: 'detailsSummary', content: [text('More')] }, { type: 'detailsContent', content: [para(text('Hidden'))] }] },
            ),
            refs,
            labels,
        );
        expect(md).toContain('## Scope\n\n### Detail\n\n- Scope\n  - Detail\n');
        expect(md).toContain('> **Warning**\n>\n> Careful\n');
        expect(md).toContain('**More**\n\nHidden\n');
    });

    it('marks the place of an image and names no file and no address (A32h)', () => {
        expect(pageToMarkdown(doc(para(text('Before')), { type: 'image', attrs: { attachmentId: 'att_1' } }, para(text('After'))), refs, labels)).toBe('Before\n\n\\[Image\\]\n\nAfter\n');
    });

    it('writes lists, nested lists and GitHub tables', () => {
        const md = pageToMarkdown(
            doc(
                { type: 'bulletList', content: [{ type: 'listItem', content: [para(text('one')), { type: 'bulletList', content: [{ type: 'listItem', content: [para(text('nested'))] }] }] }] },
                { type: 'orderedList', attrs: { start: 3 }, content: [{ type: 'listItem', content: [para(text('three'))] }] },
                {
                    type: 'table',
                    content: [
                        { type: 'tableRow', content: [{ type: 'tableHeader', content: [para(text('A|B'))] }, { type: 'tableHeader', content: [para(text('C'))] }] },
                        { type: 'tableRow', content: [{ type: 'tableCell', content: [para(text('1'))] }] },
                    ],
                },
            ),
            refs,
            labels,
        );
        expect(md).toContain('- one\n  - nested\n');
        expect(md).toContain('3. three\n');
        expect(md).toContain('| A\\|B | C |\n| --- | --- |\n| 1 |  |\n');
    });
});

describe('a page as a model reads it (6.4e)', () => {
    const read = (...content: PageJsonNode[]): string => pageToReadingText(doc(...content), refs, labels);

    it('has every word as it was written, and no address', () => {
        expect(read(para(text('# not_a [heading] *x* <b> | ~')), para(text('- one')))).toBe('# not_a [heading] *x* <b> | ~\n\n- one\n');
        expect(read(para(text('a', [{ type: 'bold' }]), text('bc '), text('d_e', [{ type: 'code' }]), text(' '), text('go', [{ type: 'link', attrs: { href: 'https://example.com/a' } }])))).toBe('abc d_e go\n');
        expect(read(para(text('one'), { type: 'hardBreak' }, text('1. two')))).toBe('one\n1. two\n');
        expect(read(para({ type: 'personMention', attrs: { id: 'u1' } }, text(' '), { type: 'workItemMention', attrs: { id: 'w1' } }, text(' '), { type: 'pageLink', attrs: { id: 'p1' } }, text(' '), { type: 'pageLink', attrs: { id: 'gone' } }))).toBe('@Ann <A> ISL-1 Plan [draft] No access\n');
    });

    it('keeps the shape: headings, lists, quotes, code, tables and what stands around them', () => {
        expect(
            read(
                { type: 'heading', attrs: { level: 2, id: 'a' }, content: [text('Scope_1')] },
                { type: 'tableOfContents' },
                { type: 'callout', attrs: { tone: 'warning' }, content: [para(text('Careful'))] },
                { type: 'details', content: [{ type: 'detailsSummary', content: [text('More')] }, { type: 'detailsContent', content: [para(text('Hidden'))] }] },
                { type: 'orderedList', attrs: { start: 3 }, content: [{ type: 'listItem', content: [para(text('three'))] }] },
                { type: 'codeBlock', content: [text('x = "a_b"')] },
                { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableHeader', content: [para(text('A'))] }] }, { type: 'tableRow', content: [{ type: 'tableCell', content: [para(text('b_c'))] }] }] },
                { type: 'image', attrs: { attachmentId: 'att_1' } },
            ),
        ).toBe('## Scope_1\n\n- Scope_1\n\n> Warning\n>\n> Careful\n\nMore\n\nHidden\n\n3. three\n\n```\nx = "a_b"\n```\n\n| A |\n| --- |\n| b_c |\n\n[Image]\n');
    });

    it('is the empty string for a page without words', () => {
        expect(read(para(), para())).toBe('');
        expect(read()).toBe('');
    });
});
