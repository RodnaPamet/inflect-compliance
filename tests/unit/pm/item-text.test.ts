/**
 * The PM module's item-text node set and its validator (Islestone; module map,
 * F2; Islestone's owner decisions 340, 356 and 368).
 *
 *   - The Tiptap-free table (`src/lib/pm/item-text.ts`) equals the schema
 *     Tiptap builds from `itemTextSchemaExtensions()`: nodes, their content,
 *     groups and attributes; marks, their order, attributes and exclusions.
 *   - Every document `sanitizeItemTextDocument` accepts builds and checks
 *     under that schema (a property over random trees, valid and not), and
 *     its projection is the document's text as ProseMirror reads it.
 *   - What it refuses, by path: unknown nodes, marks, keys and attributes, a
 *     `javascript:` link, too deep, too many nodes, too many people, too long.
 *   - An agent (6.3d) is kept only where the caller admits it; every other text
 *     keeps its words and drops the node. A plain string's token names it on the
 *     same terms.
 *   - A request's plain text loses the space it does not need, in one pass
 *     however long its lines are.
 *
 * Copied from Islestone (`tests/unit/pages/item-text.test.ts`), same licensor.
 */
import vm from 'node:vm';

import fc from 'fast-check';
import { getSchema } from '@tiptap/react';
import type { Node as PMNode, Schema } from '@tiptap/pm/model';

import { normaliseItemPlainText, plainTextToItemText } from '@/lib/pm/convert-plain-text';
import { itemTextSchemaExtensions } from '@/lib/pm/item-text-schema';
import { ITEM_TEXT_MARKS, ITEM_TEXT_MARK_ATTRS, ITEM_TEXT_MAX_DEPTH, ITEM_TEXT_MAX_MENTIONS, ITEM_TEXT_NODES, itemTextHasContent, itemTextPlainText } from '@/lib/pm/item-text';
import { DEFAULT_ITEM_TEXT_LIMITS, sanitizeItemTextDocument, type AgentAllowance } from '@/lib/pm/item-text-sanitize';
import { agentIdsOf, agentMentionTarget, agentMentionToken, mentionIdsOf, mentionTarget } from '@/lib/pm/mention-token';
import { searchableText } from '@/lib/pm/search/configuration';

const schema: Schema = getSchema(itemTextSchemaExtensions());

function accepted(raw: unknown, agents?: AgentAllowance) {
    const r = sanitizeItemTextDocument(raw, DEFAULT_ITEM_TEXT_LIMITS, agents);
    if (!r.ok) throw new Error(`refused at ${r.refusal.path}: ${r.refusal.problem}`);
    return r;
}

function refusedAt(raw: unknown): string {
    const r = sanitizeItemTextDocument(raw);
    if (r.ok) throw new Error('accepted');
    return r.refusal.path;
}

const doc = (...content: unknown[]) => ({ type: 'doc', content });
const p = (...content: unknown[]) => ({ type: 'paragraph', content });
const text = (t: string, marks?: unknown[]) => (marks ? { type: 'text', text: t, marks } : { type: 'text', text: t });

/** ProseMirror's own projection, as the item-text rule states it. */
function pmPlainText(node: PMNode): string {
    const blocks: string[] = [];
    node.descendants((n) => {
        if (!n.isTextblock) return true;
        let line = '';
        n.forEach((c) => {
            if (c.isText) line += c.text;
            else if (c.type.name === 'hardBreak') line += '\n';
            else if (c.type.name === 'personMention') line += `<@${c.attrs.id}>`;
            else if (c.type.name === 'agentMention') line += `<@agent:${c.attrs.id}>`;
        });
        blocks.push(line);
        return false;
    });
    return blocks.join('\n\n');
}

describe('the item-text table equals the Tiptap schema', () => {
    it('names the same nodes, with the same content, groups and attributes', () => {
        const fromSchema: Record<string, { content: string; groups: string[]; attrs: string[]; marks: boolean }> = {};
        schema.spec.nodes.forEach((name, spec) => {
            fromSchema[name] = {
                content: spec.content ?? 'none',
                groups: (spec.group ?? (name === 'doc' ? 'top' : '')).split(' ').filter(Boolean),
                attrs: Object.keys(spec.attrs ?? {}).sort(),
                marks: spec.marks !== '',
            };
        });
        expect(Object.keys(fromSchema).sort()).toEqual(Object.keys(ITEM_TEXT_NODES).sort());
        for (const [name, spec] of Object.entries(ITEM_TEXT_NODES)) {
            const s = fromSchema[name]!;
            expect({ name, content: spec.content, attrs: [...spec.attrs].sort(), marks: spec.marks }).toEqual({ name, content: s.content, attrs: s.attrs, marks: s.marks });
            if (spec.group !== 'top') expect(s.groups).toContain(spec.group);
        }
    });

    it('names the same marks, in the schema rank, with their attributes and exclusions', () => {
        expect(Object.keys(schema.marks)).toEqual([...ITEM_TEXT_MARKS]);
        for (const m of ITEM_TEXT_MARKS) expect([...ITEM_TEXT_MARK_ATTRS[m]].sort()).toEqual(Object.keys(schema.marks[m]!.spec.attrs ?? {}).sort());
        expect(schema.marks.code!.spec.excludes).toBe('_');
    });
});

describe('sanitizeItemTextDocument', () => {
    it('accepts what the editor writes, stores it canonically and projects it', () => {
        const r = accepted(
            doc(
                { type: 'heading', attrs: { level: 2 }, content: [text('Title')] },
                p(
                    text('Hello '),
                    text('bold', [{ type: 'italic' }, { type: 'bold' }]),
                    { type: 'hardBreak' },
                    { type: 'personMention', attrs: { id: 'user_1' } },
                    text(' see', [{ type: 'link', attrs: { href: 'https://example.com/a"b', target: null, rel: 'noopener noreferrer nofollow', class: null, title: null } }]),
                ),
                { type: 'orderedList', attrs: { start: 1, type: null }, content: [{ type: 'listItem', content: [p(text('one'))] }] },
                { type: 'codeBlock', attrs: { language: 'js' }, content: [text('x = 1')] },
                { type: 'horizontalRule' },
            ),
        );
        // Marks in rank order; the link's render-time attributes dropped, its target encoded; defaults not stored.
        expect(r.document.content[1]!.content![1]!.marks).toEqual([{ type: 'bold' }, { type: 'italic' }]);
        expect(r.document.content[1]!.content![4]!.marks).toEqual([{ type: 'link', attrs: { href: 'https://example.com/a%22b' } }]);
        expect(r.document.content[2]!.attrs).toBeUndefined();
        expect(r.document.content[3]!.attrs).toBeUndefined();
        expect(r.plainText).toBe('Title\n\nHello bold\n<@user_1> see\n\none\n\nx = 1');
        expect(r.mentionIds).toEqual(['user_1']);
        const node = schema.nodeFromJSON(r.document);
        node.check();
        expect(pmPlainText(node)).toBe(r.plainText);
    });

    it('runs every text through the plain-text sanitiser and drops what is left empty', () => {
        const r = accepted(doc(p(text('<script>alert(1)</script>'), text('&lt;b&gt;ok'))));
        // The first text is a tag and nothing else; the second decodes to a tag, which is stripped too.
        expect(r.plainText).toBe('ok');
        expect(JSON.stringify(r.document)).not.toContain('<script');
        expect(itemTextHasContent(r.document)).toBe(true);
        expect(itemTextHasContent(accepted(doc(p(text('<i></i>')))).document)).toBe(false);
        expect(itemTextHasContent(accepted(doc(p({ type: 'personMention', attrs: { id: 'u1' } }))).document)).toBe(true);
    });

    it('refuses what the set does not know, naming the path', () => {
        expect(refusedAt(doc(p(text('a')), { type: 'table', content: [] }))).toBe('content[1]');
        expect(refusedAt(doc(p(text('a', [{ type: 'underline' }]))))).toBe('content[0].content[0].marks[0]');
        expect(refusedAt(doc({ type: 'paragraph', attrs: { textAlign: 'left' } }))).toBe('content[0].attrs.textAlign');
        expect(refusedAt(doc({ type: 'paragraph', extra: 1 }))).toBe('content[0]');
        expect(refusedAt(doc(p(text('x', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }]))))).toBe('content[0].content[0].marks[0].attrs.href');
        expect(refusedAt(doc(p(text('x', [{ type: 'link', attrs: { href: 'data:text/html,<b>' } }]))))).toBe('content[0].content[0].marks[0].attrs.href');
        // An agent mention (6.3) is not a person, and names its agent by id and by nothing else.
        expect(refusedAt(doc(p({ type: 'personMention', attrs: { id: 'agent:a1' } })))).toBe('content[0].content[0].attrs.id');
        expect(refusedAt(doc(p({ type: 'agentMention', attrs: { id: 'agent:a1' } })))).toBe('content[0].content[0].attrs.id');
        expect(refusedAt(doc(p({ type: 'agentMention' })))).toBe('content[0].content[0].attrs.id');
        expect(refusedAt(doc(p({ type: 'agentMention', attrs: { id: 'a1', name: 'Helper' } })))).toBe('content[0].content[0].attrs.name');
        expect(refusedAt(doc({ type: 'agentMention', attrs: { id: 'a1' } }))).toBe('content');
        expect(refusedAt(doc({ type: 'heading', attrs: { level: 4 } }))).toBe('content[0].attrs.level');
        expect(refusedAt(doc(p(text('x', [{ type: 'code' }, { type: 'bold' }]))))).toBe('content[0].content[0].marks');
        expect(refusedAt(doc({ type: 'codeBlock', content: [text('x', [{ type: 'bold' }])] }))).toBe('content[0].content[0].marks');
        expect(refusedAt(doc({ type: 'bulletList', content: [p(text('x'))] }))).toBe('content[0].content[0]');
        expect(refusedAt(doc({ type: 'blockquote', content: [] }))).toBe('content[0].content');
        expect(refusedAt(doc())).toBe('content');
        expect(refusedAt({ type: 'paragraph', content: [] })).toBe('type');
        expect(refusedAt('not a document')).toBe('(document)');
    });

    it('keeps an agent only where the caller admits it, and drops the node and nothing else anywhere else', () => {
        const chip = (id: string) => ({ type: 'agentMention', attrs: { id } });
        const raw = doc(p(chip('a1'), text(' order '), chip('a2'), { type: 'personMention', attrs: { id: 'u1' } }), p(chip('a1')));
        const nowhere = accepted(raw);
        expect(nowhere.document.content).toEqual([p(text(' order '), { type: 'personMention', attrs: { id: 'u1' } }), { type: 'paragraph' }]);
        expect(nowhere).toMatchObject({ agentIds: [], mentionIds: ['u1'], plainText: ' order <@u1>\n\n' });
        const asked = accepted(raw, (id) => id === 'a1');
        expect(asked).toMatchObject({ agentIds: ['a1'], mentionIds: ['u1'], plainText: '<@agent:a1> order <@u1>\n\n<@agent:a1>' });
        expect([agentIdsOf(asked.document), mentionIdsOf(asked.document)]).toEqual([['a1'], ['u1']]);
        const node = schema.nodeFromJSON(asked.document);
        node.check();
        expect(pmPlainText(node)).toBe(asked.plainText);
        // A comment that says nothing but the agent's name says something; without the agent it says nothing.
        expect([accepted(doc(p(chip('a1'))), () => true), accepted(doc(p(chip('a1'))))].map((r) => itemTextHasContent(r.document))).toEqual([true, false]);
        // Neither kind of token is ever a word somebody searches for, nor one kind the other.
        expect(searchableText(`Ask ${agentMentionToken('x'.repeat(64))} now`)).toBe('Ask   now');
        expect([mentionTarget('agent:a1'), agentMentionTarget('agent:a1'), agentMentionTarget('u1'), agentMentionTarget('agent:'), agentMentionTarget('agent:a:b')]).toEqual([null, 'a1', null, null, null]);
    });

    it('caps depth, nodes, people and size', () => {
        let deep: unknown = p(text('x'));
        for (let i = 0; i < ITEM_TEXT_MAX_DEPTH; i++) deep = { type: 'blockquote', content: [deep] };
        expect(sanitizeItemTextDocument(doc(deep)).ok).toBe(false);
        const many = doc(p(...Array.from({ length: 10_001 }, () => ({ type: 'hardBreak' }))));
        expect(sanitizeItemTextDocument(many).ok).toBe(false);
        const people = doc(p(...Array.from({ length: ITEM_TEXT_MAX_MENTIONS + 1 }, (_, i) => ({ type: 'personMention', attrs: { id: `u${i}` } }))));
        expect(sanitizeItemTextDocument(people).ok).toBe(false);
        expect(sanitizeItemTextDocument(doc(p(text('x'.repeat(100_001))))).ok).toBe(false);
    });
});

// ─── The property: whatever is accepted, ProseMirror accepts ───

const nodeTypes = [...Object.keys(ITEM_TEXT_NODES).filter((n) => n !== 'doc'), 'table', 'image'];
const markArb = fc.oneof(
    fc.constantFrom(...ITEM_TEXT_MARKS, 'underline').map((type) => (type === 'link' ? { type, attrs: { href: 'https://example.com' } } : { type })),
    fc.record({ type: fc.constant('link'), attrs: fc.record({ href: fc.constantFrom('https://a.test', 'javascript:x', '/t/a', 'mailto:a@b.test', 'ftp://x') }) }),
);
const leafArb = fc.oneof(
    fc.record({ type: fc.constant('text'), text: fc.string({ maxLength: 8 }), marks: fc.option(fc.array(markArb, { maxLength: 3 }), { nil: undefined }) }, { requiredKeys: ['type', 'text'] }),
    fc.constant({ type: 'hardBreak' }),
    fc.constantFrom('u1', 'u2', 'agent:x', '').map((id) => ({ type: 'personMention', attrs: { id } })),
    fc.constantFrom('a1', 'a2', '').map((id) => ({ type: 'agentMention', attrs: { id } })),
    fc.constant({ type: 'horizontalRule' }),
);
const { tree } = fc.letrec((tie) => ({
    tree: fc.oneof(
        { depthSize: 'small', withCrossShrink: true },
        leafArb,
        fc.record({
            type: fc.constantFrom(...nodeTypes),
            attrs: fc.option(fc.oneof(fc.record({ level: fc.integer({ min: 0, max: 4 }) }), fc.record({ start: fc.integer({ min: -1, max: 3 }) })), { nil: undefined }),
            content: fc.array(tie('tree'), { maxLength: 4 }),
        }, { requiredKeys: ['type', 'content'] }),
    ),
}));

describe('every accepted document is a valid ProseMirror document', () => {
    it('holds over random trees', () => {
        let accepts = 0;
        fc.assert(
            fc.property(fc.array(tree, { minLength: 1, maxLength: 4 }), fc.boolean(), (content, asks) => {
                const agents: AgentAllowance = (id) => asks && id === 'a1';
                const r = sanitizeItemTextDocument({ type: 'doc', content }, DEFAULT_ITEM_TEXT_LIMITS, agents);
                if (!r.ok) return;
                accepts += 1;
                expect(agentIdsOf(r.document)).toEqual(r.agentIds);
                expect(r.agentIds.every(agents)).toBe(true);
                const node = schema.nodeFromJSON(r.document);
                node.check();
                expect(pmPlainText(node)).toBe(itemTextPlainText(r.document));
                // Canonical: validating the stored form again changes nothing.
                const again = sanitizeItemTextDocument(r.document, DEFAULT_ITEM_TEXT_LIMITS, agents);
                expect(again.ok && again.document).toEqual(r.document);
            }),
            { numRuns: 1500 },
        );
        // Not vacuous: the generator reaches accepted documents.
        expect(accepts).toBeGreaterThan(20);
    });
});

describe('a document from another realm', () => {
    it('is accepted as a plain object (a request body the runtime parsed), while a class instance is not', () => {
        const foreign = vm.runInNewContext('({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "from afar" }] }] })') as unknown;
        expect(Object.getPrototypeOf(foreign)).not.toBe(Object.prototype);
        const r = sanitizeItemTextDocument(foreign);
        expect(r).toMatchObject({ ok: true, plainText: 'from afar' });
        expect(sanitizeItemTextDocument(Object.assign(new Date(0), { type: 'doc', content: [] }))).toMatchObject({ ok: false, refusal: { path: '(document)' } });
        expect(sanitizeItemTextDocument(Object.assign(Object.create(null) as object, { type: 'doc', content: [{ type: 'paragraph' }] }))).toMatchObject({ ok: true });
    });
});

describe("a request's plain text", () => {
    it('loses the space at the end of its lines, and its blank lines at both ends and in a row', () => {
        expect(normaliseItemPlainText('\r\n \n  one \t\u00a0\rtwo\n\n \n\nthree\n\n')).toBe('  one\ntwo\n\nthree');
    });

    it('names an agent by its token only where the caller admits it: the edit of a comment that asked it, read as text', () => {
        const said = '<@agent:a1> and <@agent:a2>, <@u1>';
        const [line] = plainTextToItemText(said, () => true, (id) => id === 'a1')!.content;
        expect(line!.content).toEqual([{ type: 'agentMention', attrs: { id: 'a1' } }, text(' and <@agent:a2>, '), { type: 'personMention', attrs: { id: 'u1' } }]);
        expect(plainTextToItemText(said, () => true)!.content[0]!.content).toEqual([text('<@agent:a1> and <@agent:a2>, '), { type: 'personMention', attrs: { id: 'u1' } }]);
    });

    it('is read in one pass when a line is nearly all space (the longest description a request may send)', () => {
        const line = `${' '.repeat(99_999)}x`;
        const from = performance.now();
        expect(normaliseItemPlainText(line)).toBe(line);
        expect(performance.now() - from).toBeLessThan(500);
    });
});
