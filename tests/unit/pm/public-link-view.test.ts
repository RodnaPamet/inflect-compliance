/**
 * What a public link says (Islestone module 8.4e, `domain/pm/public-view.ts`), without a
 * database:
 *
 *   - every block and mark a page's text can hold comes out by its own name or not at
 *     all: the page editor's own schema is walked, so one added to it fails here until
 *     somebody decides what an outsider reads of it;
 *   - what points out of a page is said by what it is, in the text, in a table, in a
 *     heading and in the list of contents that repeats the heading;
 *   - a link leads to another site or nowhere: not into the product by a path or by its
 *     own host, and not by a scheme that runs something;
 *   - the answer is refused, not trimmed, when it holds a field that is not named.
 */
import { picturesIn, publicMilestoneState, publicPageView, PublicViewSchema, publicViewOf, type PublicBlock, type PublicView } from '@/app-layer/domain/pm/public-view';
import type { PageJsonNode } from '@/lib/pm/pages/markdown';
import { pageSchema } from '@/lib/pm/pages/projection';

const SECRET = 'zqxsecret';
const text = (words: string, ...marks: Array<Record<string, unknown>>) => ({ type: 'text', text: words, ...(marks.length > 0 ? { marks } : {}) });
const link = (href: unknown) => ({ type: 'link', attrs: { href, target: SECRET, title: SECRET } });
const p = (...content: unknown[]) => ({ type: 'paragraph', content });
const ref = (type: string) => ({ type, attrs: { id: SECRET, label: SECRET } });
const image = (attachmentId: string) => ({ type: 'image', attrs: { attachmentId, alt: SECRET, title: SECRET, src: SECRET } });
const pictures: Record<string, { ref: string; width: number | null; height: number | null }> = {
    sized: { ref: 'a'.repeat(22), width: 640, height: 480 },
    unsized: { ref: 'b'.repeat(22), width: null, height: null },
};
/** A page of these blocks as an outsider reads it, held against the schema as the reader holds it. */
function read(...content: unknown[]): PublicBlock[] {
    const view = publicPageView({ title: 'Handbook', doc: { type: 'doc', content } as PageJsonNode, pictureOf: (id) => pictures[id], ownOrigin: 'https://app.example.com' });
    return (publicViewOf(view) as Extract<PublicView, { shows: 'page' }>).blocks;
}
/** The one line of a page that holds this alone. */
const inline = (...content: unknown[]) => {
    const [block] = read(p(...content));
    return block?.is === 'paragraph' ? block.content : [];
};

describe('a page as anyone with its link reads it', () => {
    it('names every kind of block, mark and reference the page editor has', () => {
        const everything = read(
            p(text('plain'), { type: 'hardBreak' }, text('strong', { type: 'bold' }, { type: 'italic' }, { type: 'strike' }, { type: 'code' }), ref('personMention'), ref('workItemMention'), ref('pageLink')),
            { type: 'heading', attrs: { level: 2, id: SECRET, 'data-toc-id': SECRET }, content: [text('Steps')] },
            { type: 'bulletList', content: [{ type: 'listItem', content: [p(text('one'))] }] },
            { type: 'orderedList', attrs: { start: 3 }, content: [{ type: 'listItem', content: [p(text('three')), { type: 'bulletList', content: [{ type: 'listItem', content: [p(text('inner'))] }] }] }] },
            { type: 'blockquote', content: [p(text('said'))] },
            { type: 'codeBlock', attrs: { language: SECRET }, content: [text('x = 1')] },
            { type: 'horizontalRule' },
            {
                type: 'table',
                content: [
                    { type: 'tableRow', content: [{ type: 'tableHeader', attrs: { colspan: 2, rowspan: 1, colwidth: [SECRET], align: 'right' }, content: [p(text('head'))] }] },
                    { type: 'tableRow', content: [{ type: 'tableCell', attrs: { rowspan: 2, align: SECRET }, content: [p(ref('workItemMention'))] }] },
                ],
            },
            { type: 'details', attrs: { open: true }, content: [{ type: 'detailsSummary', content: [text('More')] }, { type: 'detailsContent', content: [p(text('hidden by a fold'))] }] },
            { type: 'callout', attrs: { tone: 'danger' }, content: [p(text('careful'))] },
            { type: 'callout', attrs: { tone: SECRET }, content: [p(text('note'))] },
            { type: 'tableOfContents', attrs: { items: [SECRET] } },
            ref('workItemEmbed'),
            image('sized'),
            image('unsized'),
            image('not-shown'),
        );
        expect(everything).toEqual([
            {
                is: 'paragraph',
                content: [
                    { is: 'text', text: 'plain' },
                    { is: 'break' },
                    { is: 'text', text: 'strong', styles: ['bold', 'italic', 'strike', 'code'] },
                    { is: 'reference', to: 'person' },
                    { is: 'reference', to: 'workItem' },
                    { is: 'reference', to: 'page' },
                ],
            },
            { is: 'heading', level: 2, anchor: 'h-1', content: [{ is: 'text', text: 'Steps' }] },
            { is: 'list', ordered: false, items: [[{ is: 'paragraph', content: [{ is: 'text', text: 'one' }] }]] },
            { is: 'list', ordered: true, start: 3, items: [[{ is: 'paragraph', content: [{ is: 'text', text: 'three' }] }, { is: 'list', ordered: false, items: [[{ is: 'paragraph', content: [{ is: 'text', text: 'inner' }] }]] }]] },
            { is: 'quote', blocks: [{ is: 'paragraph', content: [{ is: 'text', text: 'said' }] }] },
            { is: 'code', text: 'x = 1' },
            { is: 'rule' },
            {
                is: 'table',
                rows: [
                    [{ header: true, colspan: 2, align: 'right', blocks: [{ is: 'paragraph', content: [{ is: 'text', text: 'head' }] }] }],
                    [{ header: false, rowspan: 2, blocks: [{ is: 'paragraph', content: [{ is: 'reference', to: 'workItem' }] }] }],
                ],
            },
            { is: 'toggle', summary: [{ is: 'text', text: 'More' }], blocks: [{ is: 'paragraph', content: [{ is: 'text', text: 'hidden by a fold' }] }] },
            { is: 'callout', tone: 'danger', blocks: [{ is: 'paragraph', content: [{ is: 'text', text: 'careful' }] }] },
            { is: 'callout', tone: 'info', blocks: [{ is: 'paragraph', content: [{ is: 'text', text: 'note' }] }] },
            { is: 'contents', headings: [{ level: 2, anchor: 'h-1', content: [{ is: 'text', text: 'Steps' }] }] },
            { is: 'reference', to: 'workItem' },
            { is: 'picture', ref: 'a'.repeat(22), width: 640, height: 480 },
            { is: 'picture', ref: 'b'.repeat(22) },
            { is: 'missingPicture' },
        ]);
        expect(JSON.stringify(everything)).not.toContain(SECRET);
    });

    it("knows every node and mark of the editor's own schema: a new one is decided here, not shown by chance", () => {
        // Each is drawn above, or is a part of one that is.
        const DRAWN = [
            'doc', 'text', 'paragraph', 'heading', 'bulletList', 'orderedList', 'listItem', 'blockquote', 'codeBlock', 'horizontalRule', 'hardBreak', 'table', 'tableRow', 'tableHeader', 'tableCell',
            'details', 'detailsSummary', 'detailsContent', 'callout', 'tableOfContents', 'workItemEmbed', 'personMention', 'workItemMention', 'pageLink', 'image',
        ];
        expect(Object.keys(pageSchema().nodes).sort()).toEqual(DRAWN.sort());
        // `underline` looks like a link and says nothing; `commentMark` is somebody's comment, which an outsider is not told of.
        expect(Object.keys(pageSchema().marks).sort()).toEqual(['bold', 'code', 'italic', 'link', 'strike']);
    });

    it('leaves out a block and a mark it does not know, with everything in them', () => {
        expect(read({ type: 'newBlock', attrs: { id: SECRET }, content: [p(text(SECRET))] }, p({ type: 'newInline', content: [text(SECRET)] }, text('left', { type: 'comment', attrs: { threadId: SECRET } })))).toEqual([{ is: 'paragraph', content: [{ is: 'text', text: 'left' }] }]);
    });

    it('says of an address into the product nothing but that there was one, also in the list of contents', () => {
        const inside = 'https://app.example.com/t/acme/pm/items/ABC-1';
        const heading = { type: 'heading', attrs: { level: 1 }, content: [text(inside, link(inside)), text(' with '), ref('personMention')] };
        const said = [{ is: 'reference', to: 'address' }, { is: 'text', text: ' with ' }, { is: 'reference', to: 'person' }];
        expect(read({ type: 'tableOfContents' }, heading)).toEqual([
            { is: 'contents', headings: [{ level: 1, anchor: 'h-1', content: said }] },
            { is: 'heading', level: 1, anchor: 'h-1', content: said },
        ]);
    });

    it.each(['app.example.com/t/acme/pm/items/ABC-1', 'see App.Example.com/t/acme', '/t/acme/pm/items/ABC-1'])('says as little of an address into the product written as %s', (words) => {
        expect(inline(text(words, link('https://app.example.com/t/acme/pm/items/ABC-1')))).toEqual([{ is: 'reference', to: 'address' }]);
    });

    it('says a heading in the list of contents without a link or a style of its own', () => {
        const heading = { type: 'heading', attrs: { level: 9 }, content: [text('The norm', link('https://standards.example.org/'), { type: 'bold' }), { type: 'hardBreak' }, text('in full')] };
        expect(read({ type: 'tableOfContents' }, { type: 'blockquote', content: [heading] })[0]).toEqual({ is: 'contents', headings: [{ level: 1, anchor: 'h-1', content: [{ is: 'text', text: 'The norm' }, { is: 'text', text: ' ' }, { is: 'text', text: 'in full' }] }] });
    });

    it('draws a heading without a word as an empty line, and leaves it out of the contents', () => {
        const heading = (...content: unknown[]) => ({ type: 'heading', attrs: { level: 1 }, content });
        expect(read({ type: 'tableOfContents' }, heading(), heading(text('  '), { type: 'hardBreak' }), heading(text('Last')))).toEqual([
            { is: 'contents', headings: [{ level: 1, anchor: 'h-1', content: [{ is: 'text', text: 'Last' }] }] },
            { is: 'paragraph', content: [] },
            { is: 'paragraph', content: [] },
            { is: 'heading', level: 1, anchor: 'h-1', content: [{ is: 'text', text: 'Last' }] },
        ]);
    });

    it.each([
        ['another site', 'https://standards.example.org/7?a=1#b', 'https://standards.example.org/7?a=1#b'],
        ['an address to write to', 'mailto:office@example.org', 'mailto:office@example.org'],
        ['a telephone', 'tel:+359000000', 'tel:+359000000'],
        ['a path in the product', '/t/acme/pm/items/ABC-1', undefined],
        ["the product's own host", 'https://app.example.com/t/acme', undefined],
        ["the product's own host, written otherwise", 'HTTPS://APP.EXAMPLE.COM:443/t/acme', undefined],
        ["the product's own host over http", 'http://app.example.com/t/acme', undefined],
        ['a host with a name before it', 'https://somebody@app.example.com/t/acme', undefined],
        ['two slashes', '//app.example.com/t/acme', undefined],
        ['a script', 'javascript:alert(1)', undefined],
        ['a script with a break in it', 'java\nscript:alert(1)', undefined],
        ['a document', 'data:text/html,x', undefined],
        ['nothing', undefined, undefined],
    ])('a link to %s', (_what, href, shown) => {
        expect(inline(text('the words', link(href)))).toEqual([{ is: 'text', text: 'the words', ...(shown ? { href: shown } : {}) }]);
    });

    it('stops at a depth, and says of a page nobody wrote in that it is empty', () => {
        let deep: Record<string, unknown> = p(text(SECRET));
        for (let i = 0; i < 80; i++) deep = { type: 'blockquote', content: [deep] };
        expect(JSON.stringify(read(deep))).not.toContain(SECRET);
        expect(publicPageView({ title: 'New', doc: null, pictureOf: () => undefined, ownOrigin: null })).toEqual({ shows: 'page', title: 'New', blocks: [] });
    });

    it('names the files of the text once each, in order, wherever they stand', () => {
        const doc = { type: 'doc', content: [image('b'), { type: 'details', content: [{ type: 'detailsContent', content: [image('a'), image('b')] }] }, { type: 'image', attrs: {} }] } as PageJsonNode;
        expect(picturesIn(doc)).toEqual(['b', 'a']);
        expect(picturesIn(null)).toEqual([]);
    });
});

describe("a milestone's state", () => {
    it.each([
        [{ scope: 0, done: 0, started: 0 }, 'planned'],
        [{ scope: 3, done: 0, started: 0 }, 'planned'],
        [{ scope: 3, done: 0, started: 1 }, 'started'],
        [{ scope: 3, done: 2, started: 0 }, 'started'],
        [{ scope: 3, done: 3, started: 0 }, 'done'],
    ])('%j is %s, and says no number', (progress, state) => {
        expect(publicMilestoneState(progress)).toBe(state);
    });
});

describe('the last look at an answer', () => {
    const roadmap = { shows: 'roadmap', name: 'Warehouse', planned: { start: '2027-03-01', end: '2027-04-01' }, due: null, milestones: [{ name: 'Roof', due: '2027-03-20', state: 'started' }] } as const;
    const page = { shows: 'page', title: 'Handbook', blocks: [{ is: 'paragraph', content: [{ is: 'text', text: 'x' }] }, { is: 'table', rows: [[{ header: false, blocks: [] }]] }] } as const;

    it('lets the two answers through as they are', () => {
        for (const view of [roadmap, page]) expect(publicViewOf(view as never)).toEqual(view);
    });

    it('refuses an answer that holds anything more, at every depth', () => {
        const more: unknown[] = [
            { ...roadmap, id: 'x' },
            { ...roadmap, planned: { ...roadmap.planned, days: 31 } },
            { ...roadmap, milestones: [{ ...roadmap.milestones[0], itemCount: 4 }] },
            { ...page, projectId: 'x' },
            { ...page, blocks: [{ is: 'paragraph', content: [], id: 'x' }] },
            { ...page, blocks: [{ is: 'paragraph', content: [{ is: 'reference', to: 'person', name: 'Ana' }] }] },
            { ...page, blocks: [{ is: 'quote', blocks: [{ is: 'list', ordered: false, items: [[{ is: 'rule', id: 'x' }]] }] }] },
            { ...page, blocks: [{ is: 'table', rows: [[{ header: false, blocks: [], colwidth: 4 }]] }] },
            { ...page, blocks: [{ is: 'picture', ref: 'a'.repeat(22), fileName: 'roof.png' }] },
            { ...page, blocks: [{ is: 'heading', level: 1, anchor: 'the-editors-own-id', content: [] }] },
            { ...page, blocks: [{ is: 'contents', headings: [{ level: 1, anchor: 'h-1', content: [], text: 'x' }] }] },
            { ...page, blocks: [{ is: 'something' }] },
            { shows: 'board' },
        ];
        for (const view of more) {
            expect(PublicViewSchema.safeParse(view).success).toBe(false);
            expect(() => publicViewOf(view as never)).toThrow();
        }
    });
});
