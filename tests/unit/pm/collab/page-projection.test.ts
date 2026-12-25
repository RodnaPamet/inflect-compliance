/**
 * A PM page's projections and the shared schema (Islestone module A25, A26a;
 * Islestone's `tests/unit/pages/projection.test.ts`, sub-phase 4.1b, same
 * licensor; its owner decisions 345 and 351): what a forged state can hold
 * never reaches a projection; the three added blocks and the references
 * project, a reference as its id alone; the link
 * check is the sanitiser's schemes; the server-side transform.
 */
import * as Y from 'yjs';
import { getSchema } from '@tiptap/react';

import { itemTextSchemaExtensions } from '@/lib/pm/item-text-schema';
import { isAllowedPageUri } from '@/lib/pm/link-uri';
import { MAX_REFERENCES_PER_KIND, pageReferences, pageSchema, projectDoc, projectDocumentJson, projectState, replaceDocContent } from '@/lib/pm/pages/projection';
import { PAGE_SCHEMA_REVISION, pageSchemaExtensions } from '@/lib/pm/pages/schema';

function para(text: string, marks?: unknown[]) {
    return { type: 'paragraph', content: [{ type: 'text', text, ...(marks ? { marks } : {}) }] };
}

describe('the page schema', () => {
    it("holds decision 351's blocks, the references (A26a) and images (A32h), and nothing for external embeds or checkbox lists", () => {
        const nodes = Object.keys(pageSchema().nodes).sort();
        expect(nodes).toEqual(
            [
                'blockquote', 'bulletList', 'callout', 'codeBlock', 'details', 'detailsContent', 'detailsSummary', 'doc', 'hardBreak', 'heading', 'horizontalRule', 'image', 'listItem', 'orderedList',
                'pageLink', 'paragraph', 'personMention', 'table', 'tableCell', 'tableHeader', 'tableOfContents', 'tableRow', 'text', 'workItemEmbed', 'workItemMention',
            ].sort(),
        );
        expect(Object.keys(pageSchema().marks).sort()).toEqual(['bold', 'code', 'italic', 'link', 'strike']);
        expect(PAGE_SCHEMA_REVISION).toBe(3);
    });

    it('item text is its own smaller set: no table, toggle, callout, table of contents, image, work-item chip, embed or page link', () => {
        const nodes = Object.keys(getSchema(itemTextSchemaExtensions()).nodes);
        for (const n of ['table', 'details', 'callout', 'tableOfContents', 'image', 'workItemMention', 'workItemEmbed', 'pageLink']) expect(nodes).not.toContain(n);
        for (const n of ['paragraph', 'heading', 'bulletList', 'orderedList', 'blockquote', 'codeBlock', 'horizontalRule', 'hardBreak']) expect(nodes).toContain(n);
        expect(getSchema(pageSchemaExtensions()).nodes.callout).toBeDefined();
    });

    it("keeps a link only in the sanitiser's schemes or a same-origin path", () => {
        for (const ok of ['https://example.com/a', 'http://x.test', 'mailto:a@b.test', 'tel:+3592000', '/t/acme/pages/p1', 'HTTPS://EXAMPLE.COM']) expect(isAllowedPageUri(ok)).toBe(true);
        for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'java\tscript:alert(1)', 'data:text/html,x', 'vbscript:x', '//evil.test', '/\\evil.test', 'ftp://x', '', ' ', 'x'.repeat(3000), 42, null]) {
            expect(isAllowedPageUri(bad)).toBe(false);
        }
    });
});

describe('images in a page (A32h)', () => {
    const image = (attrs: Record<string, unknown>) => ({ type: 'image', attrs });
    const contentOf = (out: ReturnType<typeof projectDocumentJson>) => (out.ok ? out.contentJson.content : null);

    it("keeps an image as its file's id alone, and only a file the page itself holds", () => {
        const document = { type: 'doc', content: [para('Before'), image({ attachmentId: 'att_own', src: 'https://elsewhere.example/x.png', alt: 'x' }), image({ attachmentId: 'att_other' })] };
        const out = projectDocumentJson(document, { embeddedIds: new Set(['att_own']) });
        expect(contentOf(out)).toEqual([para('Before'), { type: 'image', attrs: { attachmentId: 'att_own' } }]);
        expect(out.drops.nodes).toBe(1);
        expect(out.ok && out.plainText).toBe('Before');
        // A page with no embedded file keeps none, and a caller that did not read them keeps any well-formed id.
        expect(contentOf(projectDocumentJson(document, { embeddedIds: new Set() }))).toEqual([para('Before')]);
        expect(contentOf(projectDocumentJson(document))).toHaveLength(3);
    });

    it('drops an image that names no file: an address, a data URI, nothing', () => {
        const out = projectDocumentJson({ type: 'doc', content: [image({ attachmentId: 'https://elsewhere.example/x.png' }), image({ attachmentId: 'data:image/png;base64,AA==' }), image({}), image({ attachmentId: null })] });
        expect(contentOf(out)).toEqual([{ type: 'paragraph' }]);
        expect(out.drops.nodes).toBe(4);
    });
});

describe('projections', () => {
    it('drops unknown nodes, marks and attributes and refused links, and counts them', () => {
        const out = projectDocumentJson({
            type: 'doc',
            content: [
                para('click', [{ type: 'link', attrs: { href: 'javascript:alert(1)', onclick: 'x' } }]),
                para('safe', [{ type: 'link', attrs: { href: 'https://ok.test', target: '_top', class: 'evil' } }, { type: 'underline' }]),
                { type: 'script', content: [{ type: 'text', text: 'evil body' }] },
                { type: 'heading', attrs: { level: 9, onmouseover: 'x', id: 'bad id!' }, content: [{ type: 'text', text: 'Title' }] },
                { type: 'codeBlock', attrs: { language: 'js' }, content: [{ type: 'text', text: 'code()' }] },
                { type: 'callout', attrs: { tone: 'shouting' }, content: [para('note')] },
            ],
        });
        expect(out.ok).toBe(true);
        if (!out.ok) return;
        const json = JSON.stringify(out.contentJson);
        expect(json).not.toMatch(/javascript|onclick|evil|script|underline|onmouseover|_top|"js"/);
        expect(json).toContain('https://ok.test');
        expect(out.drops).toEqual({ nodes: 1, marks: 1, attributes: 4, links: 1 });
        expect(out.plainText).toBe('click\nsafe\nTitle\ncode()\nnote');
        expect(json).toContain('"tone":"info"');
    });

    it('keeps a reference as its id alone, drops one without a valid id, and reads each kind once in order (A26a)', () => {
        const out = projectDocumentJson({
            type: 'doc',
            content: [
                {
                    type: 'paragraph',
                    content: [
                        { type: 'text', text: 'see ' },
                        { type: 'workItemMention', attrs: { id: 'wi-1', label: 'WEB-1 Secret title' } },
                        { type: 'personMention', attrs: { id: 'u-1', label: 'Ada' } },
                        { type: 'personMention', attrs: { id: 'u-1' } },
                        { type: 'pageLink', attrs: { id: 'p-1', title: 'Payroll' } },
                        { type: 'personMention', attrs: { id: 'bad id!' } },
                        { type: 'pageLink' },
                        // Only a work item's comment asks an agent (6.3d): no page holds one.
                        { type: 'agentMention', attrs: { id: 'a-1' } },
                    ],
                },
                { type: 'workItemEmbed', attrs: { id: 'wi-2' } },
                { type: 'workItemEmbed', attrs: { id: 'javascript:alert(1)' } },
            ],
        });
        expect(out.ok).toBe(true);
        if (!out.ok) return;
        const json = JSON.stringify(out.contentJson);
        expect(json).not.toMatch(/Secret title|Payroll|Ada|bad id|javascript|agentMention|a-1/);
        expect(out.drops).toMatchObject({ nodes: 4 });
        expect(pageReferences(out.contentJson)).toEqual({ people: ['u-1'], workItems: ['wi-1', 'wi-2'], pages: ['p-1'] });
        // What it names has no text of its own in the projection.
        expect(out.plainText).not.toMatch(/wi-1|u-1|p-1/);
    });

    it('reads at most the bound of each kind', () => {
        const content = Array.from({ length: MAX_REFERENCES_PER_KIND + 20 }, (_, i) => ({ type: 'workItemEmbed', attrs: { id: `wi-${i}` } }));
        const out = projectDocumentJson({ type: 'doc', content });
        expect(out.ok && pageReferences(out.contentJson).workItems.length).toBe(MAX_REFERENCES_PER_KIND);
    });

    it('projects the three added blocks', () => {
        const out = projectDocumentJson({
            type: 'doc',
            content: [
                { type: 'tableOfContents' },
                { type: 'heading', attrs: { level: 2, id: 'h-1', 'data-toc-id': 'h-1' }, content: [{ type: 'text', text: 'Section' }] },
                { type: 'details', content: [{ type: 'detailsSummary', content: [{ type: 'text', text: 'More' }] }, { type: 'detailsContent', content: [para('Hidden')] }] },
                { type: 'callout', attrs: { tone: 'warning' }, content: [para('Careful')] },
            ],
        });
        expect(out.ok && out.plainText).toBe('Section\nMore\nHidden\nCareful');
        expect(out.ok && JSON.stringify(out.contentJson)).toContain('"tableOfContents"');
    });

    it('refuses, rather than stores, a structure the schema refuses', () => {
        const out = projectDocumentJson({ type: 'doc', content: [{ type: 'tableRow', content: [] }] });
        expect(out.ok).toBe(false);
    });

    it('drops nesting past the depth cap', () => {
        let node: Record<string, unknown> = para('deep');
        for (let i = 0; i < 80; i++) node = { type: 'blockquote', content: [node] };
        const out = projectDocumentJson({ type: 'doc', content: [node] });
        expect(out.drops.nodes).toBeGreaterThan(0);
        // What is left is empty quotes the schema refuses: no projection at all, never the deep text.
        expect(out.ok ? out.plainText : '').not.toContain('deep');
    });

    it("reads a forged Yjs state, and the server-side transform replaces the page's content", () => {
        const doc = new Y.Doc();
        const fragment = doc.getXmlFragment('default');
        const p = new Y.XmlElement('paragraph');
        const t = new Y.XmlText();
        t.insert(0, 'hello', { link: { href: 'javascript:x' } });
        p.insert(0, [t]);
        fragment.insert(0, [p, new Y.XmlElement('iframe')]);
        const projected = projectState(Y.encodeStateAsUpdate(doc));
        expect(projected.ok && JSON.stringify(projected.contentJson)).toBe('{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"hello"}]}]}');
        expect(replaceDocContent(doc, { type: 'doc', content: [para('replaced')] })).toBe(true);
        expect(projectDoc(doc).ok && (projectDoc(doc) as { plainText: string }).plainText).toBe('replaced');
        expect(replaceDocContent(doc, { type: 'doc', content: [{ type: 'tableRow' }] })).toBe(false);
    });
});
