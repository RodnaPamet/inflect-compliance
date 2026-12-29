/**
 * A canvas's versions (Islestone module A30b; Islestone's
 * `tests/unit/canvas/versions.test.ts`, sub-phase 4.2d, same licensor; its
 * owner decision 395): a version's records read from its state or its stored
 * projection, the restore that writes them over the live document in one
 * transaction, the diff between two and its rows.
 */
import * as Y from 'yjs';

import { canvasDiffRows, computeCanvasDiff, hasCanvasChanges } from '@/lib/pm/canvas/diff';
import { projectCanvasDoc } from '@/lib/pm/canvas/projection';
import { applyCanvasRestore, canvasContentRecords, canvasVersionRecords, stableJson } from '@/lib/pm/canvas/restore';
import { CANVAS_META_MAP, CANVAS_META_REVISION, CANVAS_RECORDS_MAP, CANVAS_SCHEMA_REVISION, type CanvasRecord } from '@/lib/pm/canvas/schema';
import { ALL_RECORDS, ARROW, BINDING_END, BINDING_START, CONDUCTOR, DOCUMENT, ELECTRICAL_RECORDS, GEO, NOTE, PAGE, PV_STRING, richText, TERMINAL_START, TEXT, WORK_ITEM } from '../../../fixtures/pm-canvas/records';

function docWith(records: ReadonlyArray<Record<string, unknown>>, revision: number | null = CANVAS_SCHEMA_REVISION): Y.Doc {
    const doc = new Y.Doc();
    doc.transact(() => {
        const map = doc.getMap<unknown>(CANVAS_RECORDS_MAP);
        for (const r of records) map.set(r.id as string, r);
        if (revision !== null) doc.getMap<unknown>(CANVAS_META_MAP).set(CANVAS_META_REVISION, revision);
    });
    return doc;
}
const base64 = (doc: Y.Doc) => Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');
const records = (list: ReadonlyArray<Record<string, unknown>>) => list as unknown as CanvasRecord[];

describe('canvasVersionRecords', () => {
    it('reads a version from its state, projected over the canvas schema', () => {
        const got = canvasVersionRecords({ yjsState: base64(docWith(ALL_RECORDS)), contentJson: '{}' });
        expect([...got!.keys()].sort()).toEqual(ALL_RECORDS.map((r) => r.id).sort());
    });

    it("reads an electrical design's version as its own kind (A34d)", () => {
        const version = { yjsState: base64(docWith([...ELECTRICAL_RECORDS, NOTE])), contentJson: '{}' };
        expect([...canvasVersionRecords(version, 'electricalDesign')!.keys()].sort()).toEqual(ELECTRICAL_RECORDS.map((r) => r.id).sort());
    });

    it('carries a revision-1 state to the current revision before projecting it', () => {
        const got = canvasVersionRecords({ yjsState: base64(docWith([DOCUMENT, PAGE, NOTE], 1)), contentJson: '{}' });
        expect(got?.has(NOTE.id)).toBe(true);
    });

    it('drops what the canvas schema refuses, as the store path does', () => {
        const bad = { ...NOTE, id: 'shape:bad', props: { ...NOTE.props, colour: 'red' } };
        const got = canvasVersionRecords({ yjsState: base64(docWith([DOCUMENT, PAGE, NOTE, bad])), contentJson: '{}' });
        expect(got?.has('shape:bad')).toBe(false);
        expect(got?.has(NOTE.id)).toBe(true);
    });

    it('falls back to the stored projection when the version holds no state, and refuses one that does not parse', () => {
        const contentJson = JSON.stringify(projectCanvasDoc(docWith([DOCUMENT, PAGE, TEXT])).content);
        expect([...canvasVersionRecords({ yjsState: null, contentJson })!.keys()].sort()).toEqual([DOCUMENT.id, PAGE.id, TEXT.id].sort());
        // An electrical design whole: one record refused would refuse them all (#6913, a layout that names a library entry).
        expect(canvasContentRecords(JSON.stringify({ records: ELECTRICAL_RECORDS }))?.size).toBe(ELECTRICAL_RECORDS.length);
        expect(canvasContentRecords('not json')).toBeNull();
        expect(canvasContentRecords(JSON.stringify({ records: [{ id: 'shape:x', typeName: 'shape', type: 'image' }] }))).toBeNull();
        expect(canvasContentRecords(JSON.stringify({ revision: 2 }))).toBeNull();
    });
});

describe('applyCanvasRestore', () => {
    it('writes the version over the live canvas in one transaction: adds, changes and removes', () => {
        const live = docWith([DOCUMENT, PAGE, NOTE, { ...GEO, x: 999 }, TEXT]);
        const target = canvasVersionRecords({ yjsState: base64(docWith([DOCUMENT, PAGE, NOTE, GEO, ARROW, BINDING_START, BINDING_END])), contentJson: '{}' })!;
        expect(target.has(ARROW.id)).toBe(true);
        let transactions = 0;
        live.on('afterTransaction', () => (transactions += 1));
        const counts = applyCanvasRestore(live, target, 'restore');
        expect(transactions).toBe(1);
        expect(counts).toEqual({ added: 3, changed: 1, removed: 1 });
        const after = projectCanvasDoc(live).content.records;
        expect(after.map((r) => r.id).sort()).toEqual([...target.keys()].sort());
        expect(stableJson(after.find((r) => r.id === GEO.id))).toBe(stableJson(target.get(GEO.id)));
    });

    it("leaves the live document's meta alone and writes nothing for a record that only differs in key order", () => {
        const live = docWith([DOCUMENT, PAGE, NOTE]);
        live.getMap<unknown>(CANVAS_META_MAP).set('tldrawSchema', { schemaVersion: 2, sequences: {} });
        const reordered = Object.fromEntries(Object.entries(NOTE).reverse());
        const counts = applyCanvasRestore(live, new Map(records([DOCUMENT, PAGE, reordered]).map((r) => [r.id, r] as const)), null);
        expect(counts).toEqual({ added: 0, changed: 0, removed: 0 });
        expect(live.getMap<unknown>(CANVAS_META_MAP).get('tldrawSchema')).toEqual({ schemaVersion: 2, sequences: {} });
    });
});

describe('computeCanvasDiff', () => {
    it('classes shapes and connectors by id: added, removed, moved, changed', () => {
        const before = records([DOCUMENT, PAGE, NOTE, GEO, TEXT, BINDING_START]);
        const after = records([
            DOCUMENT,
            PAGE,
            { ...NOTE, x: NOTE.x + 40, y: NOTE.y + 10 },
            { ...GEO, props: { ...GEO.props, richText: richText('changed') } },
            { ...TEXT, id: 'shape:text2' },
            { ...BINDING_START, props: { ...BINDING_START.props, isExact: true } },
            BINDING_END,
        ]);
        const diff = computeCanvasDiff(before, after);
        expect(Object.fromEntries(diff.shapes)).toEqual({ [NOTE.id]: 'moved', [GEO.id]: 'modified', [TEXT.id]: 'removed', 'shape:text2': 'added' });
        expect(Object.fromEntries(diff.bindings)).toEqual({ [BINDING_START.id]: 'modified', [BINDING_END.id]: 'added' });
        expect(diff.summary).toEqual({ shapesAdded: 1, shapesRemoved: 1, shapesMoved: 1, shapesModified: 1, bindingsAdded: 1, bindingsRemoved: 0, bindingsModified: 1 });
        expect(hasCanvasChanges(diff)).toBe(true);
    });

    it('a move under half a unit is no change, and a move with anything else is a change', () => {
        const nudge = computeCanvasDiff(records([NOTE]), records([{ ...NOTE, x: NOTE.x + 0.3 }]));
        expect(nudge.shapes.get(NOTE.id)).toBe('unchanged');
        expect(hasCanvasChanges(nudge)).toBe(false);
        const both = computeCanvasDiff(records([NOTE]), records([{ ...NOTE, x: NOTE.x + 50, props: { ...NOTE.props, color: 'red' } }]));
        expect(both.shapes.get(NOTE.id)).toBe('modified');
    });

    it('ignores the document and page records', () => {
        const diff = computeCanvasDiff(records([DOCUMENT, PAGE]), records([{ ...DOCUMENT, name: 'x' }, { ...PAGE, name: 'Other' }]));
        expect(hasCanvasChanges(diff)).toBe(false);
    });
});

describe('canvasDiffRows', () => {
    it('lists the changes by class, then by their words: a removed shape as it was, an item\'s shape by its id alone', () => {
        const before = records([DOCUMENT, PAGE, NOTE, GEO, TEXT]);
        const after = records([DOCUMENT, PAGE, { ...NOTE, x: NOTE.x + 40 }, { ...GEO, props: { ...GEO.props, richText: richText('Renamed') } }, WORK_ITEM, BINDING_START]);
        expect(canvasDiffRows(computeCanvasDiff(before, after), before, after)).toEqual([
            { id: BINDING_START.id, cls: 'added', kind: 'end', text: '', workItemId: null },
            { id: WORK_ITEM.id, cls: 'added', kind: 'workItem', text: '', workItemId: WORK_ITEM.props.workItemId },
            { id: TEXT.id, cls: 'removed', kind: 'text', text: 'Hello', workItemId: null },
            { id: NOTE.id, cls: 'moved', kind: 'note', text: 'A sticky', workItemId: null },
            { id: GEO.id, cls: 'modified', kind: 'geo', text: 'Renamed', workItemId: null },
        ]);
    });

    it("names an electrical design's symbols and conductors by what the drawing calls them, and a conductor's end as one (A34d)", () => {
        const after = records([DOCUMENT, PAGE, PV_STRING, CONDUCTOR, TERMINAL_START]);
        const rows = canvasDiffRows(computeCanvasDiff(records([DOCUMENT, PAGE]), after), records([DOCUMENT, PAGE]), after);
        expect(rows.map(({ kind, text }) => [kind, text])).toEqual([['conductorEnd', ''], ['islestone-electrical', expect.stringContaining('PV1')], ['islestone-conductor', 'W1']]);
    });
});
