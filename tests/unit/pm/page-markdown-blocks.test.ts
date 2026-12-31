/**
 * A PM page as Markdown, block by block: nested lists, tables with short rows,
 * the added blocks with parts missing, and what is written for a node that is
 * empty, unknown or nested too deep. `page-markdown.test.ts` holds escaping,
 * links and references.
 */
import { headingsOf, pageToMarkdown, referenceIdsOf, textOfNode, type PageJsonNode, type PageReferenceResolver } from '@/lib/pm/pages/markdown';

const text = (t: string, ...marks: string[]): PageJsonNode => ({ type: 'text', text: t, ...(marks.length > 0 ? { marks: marks.map((type) => ({ type })) } : {}) });
const node = (type: string, ...content: PageJsonNode[]): PageJsonNode => ({ type, content });
const para = (...content: PageJsonNode[]) => node('paragraph', ...content);
const li = (...content: PageJsonNode[]) => node('listItem', ...content);
const doc = (...content: PageJsonNode[]) => node('doc', ...content);
const BREAK: PageJsonNode = { type: 'hardBreak' };

const labels = { tones: { info: 'Information', success: 'Success', warning: 'Warning', danger: 'Danger' }, noAccess: 'No access', unknownPerson: 'Unknown person', image: 'Image' };
const refs: PageReferenceResolver = {
    item: (id) => (id === 'w1' ? { key: 'ISL-1', href: 'javascript:alert(1)' } : null),
    page: (id) => (id === 'p1' ? { title: 'Plan', href: '//elsewhere.example' } : null),
    person: () => null,
};
const md = (...content: PageJsonNode[]) => pageToMarkdown(doc(...content), refs, labels);

/** `inner` inside `levels` quotes. */
function deep(inner: PageJsonNode, levels: number): PageJsonNode {
    let out = inner;
    for (let i = 0; i < levels; i += 1) out = node('blockquote', out);
    return out;
}

describe('inline text', () => {
    it('writes each mark, the outermost first, and one run for neighbours marked alike', () => {
        expect(md(para(text('a', 'strike'), text('b', 'italic'), text('c', 'bold', 'italic', 'strike')))).toBe('~~a~~*b****~~c~~***\n');
        expect(md(para(text('one ', 'bold'), text('run', 'bold'), { type: 'text', marks: [{ type: 'bold' }] }))).toBe('**one run**\n');
        const link = (href: string): PageJsonNode => ({ type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href } }] });
        expect(md(para(link('https://a.example'), link('https://b.example')))).toBe('[x](https://a.example)[x](https://b.example)\n');
    });

    it('writes nothing for text with no characters, and a hard break as a break', () => {
        expect(md(para(text('', 'bold'), { type: 'text' }, text('a'), BREAK, text('- b')))).toBe('a\\\n\\- b\n');
    });

    it('writes a reference with no id as one nobody can see, and no target it may not link to', () => {
        expect(md(para({ type: 'personMention' }, text(' '), { type: 'workItemMention' }, text(' '), { type: 'pageLink', attrs: { id: 7 } }))).toBe('@Unknown person No access No access\n');
        expect(md(para({ type: 'workItemMention', attrs: { id: 'w1' } }, text(' '), { type: 'pageLink', attrs: { id: 'p1' } }))).toBe('[ISL-1]() [Plan]()\n');
        expect(md(para(text('a'), { type: 'sparkle', attrs: { id: 'x' } }))).toBe('a\n');
    });
});

describe('blocks', () => {
    it('writes a heading on one line at a level from 1 to 6', () => {
        const heading = (level: unknown) => ({ ...node('heading', text('A'), BREAK, text('b')), attrs: { level } });
        expect(md(heading(2))).toBe('## A\\ b\n');
        expect(md(heading(9))).toBe('###### A\\ b\n');
        expect(md(heading('none'))).toBe('# A\\ b\n');
        expect(md(node('heading', text('A')))).toBe('# A\n');
    });

    it('quotes every line, the empty ones between blocks included', () => {
        expect(md(node('blockquote', para(text('a')), para(text('b'))))).toBe('> a\n>\n> b\n');
    });

    it('leads a callout with its tone, an unknown one as information, and writes one with no body', () => {
        const callout = (tone: string | undefined, ...body: PageJsonNode[]) => ({ ...node('callout', ...body), attrs: { tone } });
        expect(md(callout('danger', para(text('Stop')), para(text('Now'))))).toBe('> **Danger**\n>\n> Stop\n>\n> Now\n');
        expect(md(callout('loud'))).toBe('> **Information**\n');
        expect(md(callout(undefined, para()))).toBe('> **Information**\n');
    });

    it('writes a toggle as its summary in bold and its content, whichever of them it has', () => {
        const summary = node('detailsSummary', text('More'));
        const content = node('detailsContent', para(text('Body')));
        expect(md(node('details', summary, content))).toBe('**More**\n\nBody\n');
        expect(md(node('details', content))).toBe('Body\n');
        expect(md(node('details', summary))).toBe('**More**\n');
        expect(md({ type: 'details' }, para(text('after')))).toBe('after\n');
        expect(md(content)).toBe('Body\n');
    });

    it('numbers an ordered list from its start, and keeps a nested list tight and indented to its item', () => {
        const nested = node('bulletList', li(para(text('x')), para(text('y'))), li());
        expect(md({ ...node('orderedList', li(para(text('a')), nested), li(para(text('b')))), attrs: { start: 9 } })).toBe('9. a\n   - x\n\n     y\n   - \n10. b\n');
        expect(md(node('orderedList', li(para(text('a')))))).toBe('1. a\n');
        expect(md({ ...node('orderedList', li(para(text('a')))), attrs: { start: 'x' } })).toBe('1. a\n');
        expect(md({ type: 'bulletList' }, para(text('after')))).toBe('after\n');
    });

    it('writes a rule, an image as its place, and an empty code block as its fences', () => {
        expect(md({ type: 'horizontalRule' }, { type: 'image' }, { type: 'codeBlock' })).toBe('---\n\n\\[Image\\]\n\n```\n\n```\n');
    });

    it('fills a short row of a table, joins the lines of a cell, and writes no table without rows', () => {
        const cell = (...content: PageJsonNode[]) => node('tableCell', ...content);
        const row = (...cells: PageJsonNode[]) => node('tableRow', ...cells);
        expect(md(node('table', row(cell(para(text('A|1'))), cell(para(text('B')))), row(cell(para(text('a'), BREAK, text('b')), para(text('c'))))))).toBe('| A\\|1 | B |\n| --- | --- |\n| a b c |  |\n');
        expect(md(node('table', { type: 'tableRow' }, row({ type: 'tableCell' }, cell({ type: 'paragraph' }))))).toBe('|  |  |\n| --- | --- |\n|  |  |\n');
        expect(md({ type: 'table' }, node('table', para(text('stray'))), para(text('after')))).toBe('after\n');
    });

    it("writes an unknown block's content, and nothing for one with none", () => {
        expect(md(node('columns', para(text('left'))), { type: 'widget' })).toBe('left\n');
    });

    it('indents the table of contents from its highest heading, leaving empty ones out', () => {
        const heading = (level: number, t: string) => ({ ...node('heading', text(t)), attrs: { level } });
        expect(md({ type: 'tableOfContents' }, heading(2, 'Two'), heading(3, 'Three'), heading(1, ' '))).toBe('- Two\n  - Three\n\n## Two\n\n### Three\n\n#  \n');
    });
});

describe('a page with little in it', () => {
    it('is the empty string with no title, and the title alone with one', () => {
        expect(pageToMarkdown({ type: 'doc' }, refs, labels)).toBe('');
        expect(pageToMarkdown(doc(para()), refs, labels, 'Empty')).toBe('# Empty\n');
    });

    it('starts and ends with a line that says something', () => {
        const space = para(text(' '));
        expect(md(space, para(text('a')), space)).toBe('a\n');
    });
});

describe('what a document names', () => {
    it('lists headings with their level, text and the id they may be linked by', () => {
        const heading = (attrs: Record<string, unknown> | undefined, ...content: PageJsonNode[]) => ({ ...node('heading', ...content), attrs });
        expect(
            headingsOf(doc(heading({ level: 3, id: 'h-3' }, text('A'), BREAK, text('b ')), node('blockquote', heading({ level: 7, 'data-toc-id': 'toc_1' }, text('Deep'))), heading({ level: 1, id: 'not an id' }), heading(undefined, text('Bare')))),
        ).toEqual([
            { level: 3, text: 'A b', id: 'h-3' },
            { level: 1, text: 'Deep', id: 'toc_1' },
            { level: 1, text: '', id: null },
            { level: 1, text: 'Bare', id: null },
        ]);
    });

    it('lists each referenced id once, by kind, and none that is not an id', () => {
        const ref = (type: string, id: unknown): PageJsonNode => ({ type, attrs: { id } });
        expect(referenceIdsOf(doc(para(ref('personMention', 'u1'), ref('personMention', 'u1'), ref('workItemMention', 'w1'), ref('pageLink', 'p1'), ref('pageLink', 'a/b'), ref('heading', 'h1')), ref('workItemEmbed', 'w2')))).toEqual({
            people: ['u1'],
            workItems: ['w1', 'w2'],
            pages: ['p1'],
        });
    });

    it('stops reading past 64 levels, in every reader', () => {
        const heading: PageJsonNode = { ...node('heading', text('Buried')), attrs: { level: 1 } };
        const mention: PageJsonNode = { type: 'personMention', attrs: { id: 'u1' } };
        expect(headingsOf(doc(deep(heading, 60)))).toHaveLength(1);
        expect(headingsOf(doc(deep(heading, 70)))).toEqual([]);
        expect(referenceIdsOf(doc(deep(para(mention), 60))).people).toEqual(['u1']);
        expect(referenceIdsOf(doc(deep(para(mention), 70))).people).toEqual([]);
        expect(textOfNode(deep(para(text('Buried')), 60))).toBe('Buried');
        expect(textOfNode(deep(para(text('Buried')), 70))).toBe('');
        expect(md(deep(para(text('Buried')), 70))).toBe('');
    });
});
