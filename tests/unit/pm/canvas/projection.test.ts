/**
 * The canvas projection, its text alternative and the operation set (Islestone
 * module A29a, A30a; Islestone's `tests/unit/canvas/projection.test.ts`, sub-phase
 * 4.2b, same licensor; its decisions 387 to 389): what the store path derives
 * from a canvas's document, and the private port's checked, all-or-nothing
 * changes.
 */
import * as Y from 'yjs';

import { applyCanvasOperations, CanvasOperationsSchema } from '@/lib/pm/canvas/operations';
import { projectCanvasDoc } from '@/lib/pm/canvas/projection';
import { canvasTextDocument, storedDocumentOf } from '@/lib/pm/canvas/text-document';
import { pageToMarkdown } from '@/lib/pm/pages/markdown';
import { CANVAS_FILE_SRC_PREFIX, CANVAS_LIMITS, CANVAS_META_MAP, CANVAS_META_REVISION, CANVAS_RECORDS_MAP, CANVAS_SCHEMA_REVISION, type CanvasContent } from '@/lib/pm/canvas/schema';
import { ALL_RECORDS, ARROW, BINDING_END, BINDING_START, DOCUMENT, FRAME, GEO, IMAGE, IMAGE_ASSET, LISTS_NOTE, LISTS_PLAIN_TEXT, NOTE, PAGE, richText, TEXT, WORK_ITEM } from '../../../fixtures/pm-canvas/records';

function docWith(records: ReadonlyArray<Record<string, unknown>>, extra: Record<string, unknown> = {}): Y.Doc {
    const doc = new Y.Doc();
    const map = doc.getMap<unknown>(CANVAS_RECORDS_MAP);
    doc.transact(() => {
        for (const r of records) map.set(r.id as string, r);
        for (const [k, v] of Object.entries(extra)) map.set(k, v);
    });
    return doc;
}

const shape = (n: number) => ({ ...NOTE, id: `shape:n${n}`, y: n, props: { ...NOTE.props, richText: richText(`note ${n}`) } });

describe('projectCanvasDoc', () => {
    it('projects the validated records sorted by id, at the canvas revision', () => {
        const projection = projectCanvasDoc(docWith(ALL_RECORDS));
        expect(projection.content.revision).toBe(CANVAS_SCHEMA_REVISION);
        expect(projection.content.records.map((r) => r.id)).toEqual(ALL_RECORDS.map((r) => r.id).sort());
        expect(Object.values(projection.drops).every((n) => n === 0)).toBe(true);
        expect(projection.over).toBeNull();
    });

    it('drops and counts what it refuses, by reason', () => {
        const projection = projectCanvasDoc(
            docWith([DOCUMENT, PAGE, TEXT, ARROW, BINDING_START], {
                'shape:forged': { ...GEO, id: 'shape:forged', props: { ...GEO.props, url: 'javascript:alert(1)' } },
                'asset:a': { id: 'asset:a', typeName: 'asset' },
                'asset:gone': { ...IMAGE_ASSET, id: 'asset:gone' },
                'shape:nofile': { ...IMAGE, id: 'shape:nofile', props: { ...IMAGE.props, assetId: 'asset:nowhere' } },
                'shape:wrongkey': TEXT,
                'page:two': { ...PAGE, id: 'page:two' },
                'shape:orphan': { ...TEXT, id: 'shape:orphan', parentId: 'shape:gone' },
            }),
        );
        // BINDING_START names the note, and an image an asset, that is not on this canvas; an asset no image draws goes uncounted.
        expect(projection.drops).toEqual({ type: 1, invalid: 1, key: 1, extraPage: 1, kind: 0, orphan: 1, dangling: 2, file: 0 });
        expect(projection.content.records.map((r) => r.id)).toEqual(['document:document', 'page:page', 'shape:arrow1', 'shape:text1']);
    });

    it('keeps an image only with an asset that names one of the canvas\'s own embedded files (A32h)', () => {
        const doc = docWith([DOCUMENT, PAGE, TEXT, IMAGE_ASSET, IMAGE, { ...IMAGE_ASSET, id: 'asset:other', props: { ...IMAGE_ASSET.props, src: `${CANVAS_FILE_SRC_PREFIX}att_other` } }, { ...IMAGE, id: 'shape:other', props: { ...IMAGE.props, assetId: 'asset:other' } }]);
        const own = projectCanvasDoc(doc, 'whiteboard', { embeddedIds: new Set(['att_1']) });
        expect(own.content.records.map((r) => r.id)).toEqual(['asset:one', 'document:document', 'page:page', 'shape:image1', 'shape:text1']);
        expect(own.drops).toMatchObject({ file: 1, dangling: 1 });
        const none = projectCanvasDoc(doc, 'whiteboard', { embeddedIds: new Set() });
        expect(none.content.records.map((r) => r.id)).toEqual(['document:document', 'page:page', 'shape:text1']);
    });

    it('orders the texts by reading order: shapes by position, a frame with what it holds, then connector labels', () => {
        const inFrame = { ...NOTE, id: 'shape:inframe', parentId: FRAME.id, x: 5, y: 5, props: { ...NOTE.props, richText: richText('Inside') } };
        const projection = projectCanvasDoc(docWith([DOCUMENT, PAGE, TEXT, NOTE, GEO, FRAME, ARROW, inFrame]));
        expect(projection.texts).toEqual(['Hello', 'A sticky', 'Box', 'Plan', 'Inside', 'next']);
    });

    it("projects a list's text a line an item, with its bullets, numbers and indentation (decision 505)", () => {
        const projection = projectCanvasDoc(docWith([DOCUMENT, PAGE, TEXT, LISTS_NOTE]));
        expect(projection.texts).toEqual(['Hello', LISTS_PLAIN_TEXT]);
        expect(projection.content.records.map((r) => r.id)).toContain(LISTS_NOTE.id);
    });

    it('counts the caps over the raw entries, so a refused record still counts', () => {
        const many = Array.from({ length: CANVAS_LIMITS.shapes }, (_, i) => shape(i));
        expect(projectCanvasDoc(docWith([DOCUMENT, PAGE, ...many])).over).toBeNull();
        const past = projectCanvasDoc(docWith([DOCUMENT, PAGE, ...many], { 'shape:junk': { typeName: 'shape' } }));
        expect(past.over).toEqual({ cap: 'shapes', count: CANVAS_LIMITS.shapes + 1, limit: CANVAS_LIMITS.shapes });
    });

    it('names the work items its shapes hold, once each, and caps those shapes on their own (A30a, decision 389)', () => {
        const item = (n: number, workItemId: string) => ({ ...WORK_ITEM, id: `shape:i${n}`, props: { ...WORK_ITEM.props, workItemId } });
        const projection = projectCanvasDoc(docWith([DOCUMENT, PAGE, TEXT, item(1, 'cmb'), item(2, 'cma'), item(3, 'cmb')]));
        expect(projection.workItemIds).toEqual(['cma', 'cmb']);
        expect(projection.counts).toEqual({ shapes: 4, bindings: 0, workItemShapes: 3 });
        const limit = CANVAS_LIMITS.workItemShapes;
        const many = Array.from({ length: limit }, (_, i) => item(i, 'cma'));
        expect(projectCanvasDoc(docWith([DOCUMENT, PAGE, ...many])).over).toBeNull();
        expect(projectCanvasDoc(docWith([DOCUMENT, PAGE, ...many, item(limit, 'cma')])).over).toEqual({ cap: 'workItemShapes', count: limit + 1, limit });
    });

    it('reads the meta the binding wrote', () => {
        const doc = docWith([DOCUMENT, PAGE]);
        doc.getMap(CANVAS_META_MAP).set(CANVAS_META_REVISION, CANVAS_SCHEMA_REVISION);
        expect(projectCanvasDoc(doc).revision).toBe(CANVAS_SCHEMA_REVISION);
        expect(projectCanvasDoc(docWith([])).revision).toBeNull();
    });
});

describe('the text alternative', () => {
    const LABELS = { tones: { info: 'Info', success: 'Success', warning: 'Warning', danger: 'Danger' }, noAccess: 'No access', unknownPerson: 'Unknown person', image: 'Image' };
    const NO_REFS = { item: () => null, page: () => null, person: () => null };
    const contentOf = (records: ReadonlyArray<Record<string, unknown>>): CanvasContent => projectCanvasDoc(docWith([DOCUMENT, PAGE, ...records])).content;
    const markdownOf = (records: ReadonlyArray<Record<string, unknown>>, refs: Parameters<typeof pageToMarkdown>[1] = NO_REFS) => pageToMarkdown(canvasTextDocument(contentOf(records)), refs, LABELS, 'Plan');

    it("reads a stored canvas as a list of its shapes' texts in reading order, each shape one item", () => {
        const stored = JSON.stringify(projectCanvasDoc(docWith([DOCUMENT, PAGE, ARROW, LISTS_NOTE, TEXT])).content);
        const list = storedDocumentOf('CANVAS', stored) as { content: Array<{ type: string; content: unknown[] }> };
        expect(list.content.map((b) => [b.type, b.content.length])).toEqual([['bulletList', 3]]);
        const written = [{ ...TEXT, props: { ...TEXT.props, richText: { type: 'doc', content: ['One', 'two'].map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })) } } }, { ...NOTE, props: { ...NOTE.props, richText: richText('<b>&') } }];
        expect(markdownOf(written)).toBe('# Plan\n\n- One\\\n  two\n- \\<b\\>\\&\n');
    });

    it("names a work item's shape as each reader may see the item, in its place (A30a)", () => {
        const drawn = [TEXT, WORK_ITEM, FRAME];
        expect(markdownOf(drawn, { ...NO_REFS, item: (id: string) => (id === 'cmitem1' ? { key: 'WEB-7', title: 'Write the brief', href: 'https://app.test/WEB-7' } : null) } as never)).toContain('WEB-7');
        expect(markdownOf(drawn)).toBe('# Plan\n\n- Hello\n- No access\n- Plan\n');
    });

    it('is an empty document for an empty canvas, nothing for one never stored, and a text page is its own', () => {
        expect(storedDocumentOf('CANVAS', JSON.stringify(projectCanvasDoc(docWith([DOCUMENT, PAGE])).content))).toEqual({ type: 'doc', content: [] });
        expect(storedDocumentOf('CANVAS', null)).toBeNull();
        expect(storedDocumentOf('TEXT', '{"type":"doc","content":[]}')).toEqual({ type: 'doc', content: [] });
    });
});

describe('applyCanvasOperations', () => {
    const base = () => docWith([DOCUMENT, PAGE, NOTE, GEO]);
    const ids = (doc: Y.Doc) => [...doc.getMap(CANVAS_RECORDS_MAP).keys()].sort();

    it('adds, changes and removes in one transaction with the given origin', () => {
        const doc = base();
        const origins: unknown[] = [];
        doc.on('afterTransaction', (tx) => origins.push(tx.origin));
        const origin = { port: true };
        const ops = CanvasOperationsSchema.parse([
            { op: 'add', records: [ARROW, BINDING_START, BINDING_END] },
            { op: 'setProps', id: GEO.id, props: { color: 'red' } },
        ]);
        expect(applyCanvasOperations(doc, ops, origin)).toEqual({ ok: true, changed: 4 });
        expect(origins).toEqual([origin]);
        expect((doc.getMap(CANVAS_RECORDS_MAP).get(GEO.id) as { props: { color: string } }).props.color).toBe('red');
        expect(doc.getMap(CANVAS_META_MAP).get(CANVAS_META_REVISION)).toBe(CANVAS_SCHEMA_REVISION);
        // Removing a shape takes the bindings touching it.
        expect(applyCanvasOperations(doc, [{ op: 'remove', ids: [NOTE.id] }], origin)).toEqual({ ok: true, changed: 2 });
        expect(ids(doc)).toEqual(['binding:b2', 'document:document', 'page:page', 'shape:arrow1', 'shape:geo1']);
    });

    it('refuses the whole set when one operation does not hold, and changes nothing', () => {
        const cases: Array<[unknown[], string]> = [
            [[{ op: 'add', records: [TEXT] }, { op: 'add', records: [{ ...GEO, id: 'shape:bad', props: { ...GEO.props, url: 'javascript:x' } }] }], 'INVALID_RECORD'],
            [[{ op: 'add', records: [NOTE] }], 'EXISTS'],
            [[{ op: 'setProps', id: 'shape:nope', props: {} }], 'NOT_FOUND'],
            [[{ op: 'setProps', id: NOTE.id, props: { color: 'tartan' } }], 'INVALID_RECORD'],
            [[{ op: 'add', records: [{ ...TEXT, parentId: 'shape:missing' }] }], 'NOT_ON_CANVAS'],
            [[{ op: 'add', records: [{ ...BINDING_START, fromId: NOTE.id }] }], 'NOT_ON_CANVAS'],
            // An image draws an asset the canvas already holds; an operation adds none (A32h).
            [[{ op: 'add', records: [IMAGE] }], 'NOT_ON_CANVAS'],
            [[{ op: 'add', records: [IMAGE_ASSET] }], 'INVALID_RECORD'],
            [[{ op: 'remove', ids: ['shape:nope'] }], 'NOT_FOUND'],
            [[{ op: 'add', records: [DOCUMENT] }], 'INVALID_RECORD'],
        ];
        for (const [ops, reason] of cases) {
            const doc = base();
            const before = ids(doc);
            expect(applyCanvasOperations(doc, CanvasOperationsSchema.parse(ops), null)).toMatchObject({ ok: false, reason });
            expect(ids(doc)).toEqual(before);
        }
    });

    it('refuses a set that would pass a cap (decision 389)', () => {
        const doc = docWith([DOCUMENT, PAGE, ...Array.from({ length: CANVAS_LIMITS.shapes - 1 }, (_, i) => shape(i))]);
        expect(applyCanvasOperations(doc, [{ op: 'add', records: [TEXT] }], null)).toMatchObject({ ok: true });
        expect(applyCanvasOperations(doc, [{ op: 'add', records: [{ ...TEXT, id: 'shape:one-more' }] }], null)).toEqual({
            ok: false, reason: 'OVER_CAP', cap: 'shapes', count: CANVAS_LIMITS.shapes + 1, limit: CANVAS_LIMITS.shapes,
        });
    });

    it('parses only operations of the set', () => {
        expect(CanvasOperationsSchema.safeParse([{ op: 'replaceAll', records: [] }]).success).toBe(false);
        expect(CanvasOperationsSchema.safeParse([]).success).toBe(false);
        expect(CanvasOperationsSchema.safeParse([{ op: 'remove', ids: ['document:document'] }]).success).toBe(false);
    });
});
