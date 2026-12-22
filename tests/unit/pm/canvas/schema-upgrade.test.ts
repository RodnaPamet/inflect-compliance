/**
 * The canvas schema's upgrade (Islestone module A30a; Islestone's
 * `tests/unit/canvas/schema-upgrade.test.ts`, sub-phase 4.2c, same licensor;
 * its decision 387, "an upgrade carries a tested transform run by the server"): a
 * document of an earlier revision is carried to the current one (A34d, A32h) whole, in
 * one transaction, and a current client's binding then edits it and states its own
 * tldraw schema.
 */
import * as Y from 'yjs';

import { projectCanvasDoc } from '@/lib/pm/canvas/projection';
import { CANVAS_META_MAP, CANVAS_META_REVISION, CANVAS_META_TLDRAW_SCHEMA, CANVAS_RECORDS_MAP, CANVAS_SCHEMA_REVISION } from '@/lib/pm/canvas/schema';
import { upgradeCanvasDoc } from '@/lib/pm/canvas/schema-upgrade';
import { bindCanvas } from '@/lib/pm/canvas/yjs-binding';
import { DOCUMENT, NOTE, PAGE, TEXT, WORK_ITEM } from '../../../fixtures/pm-canvas/records';
import { headlessCanvasStore } from '../../../helpers/pm-canvas-store';

/** A document as A29's binding (revision 1) or A30's (revision 2, with an item's shape) left it, and its tldraw schema. */
function docAt(revision: 1 | 2): Y.Doc {
    const doc = new Y.Doc();
    const records = doc.getMap<unknown>(CANVAS_RECORDS_MAP);
    const meta = doc.getMap<unknown>(CANVAS_META_MAP);
    doc.transact(() => {
        for (const r of [DOCUMENT, PAGE, TEXT, NOTE, ...(revision === 2 ? [WORK_ITEM] : [])]) records.set(r.id, r);
        meta.set(CANVAS_META_REVISION, revision);
        meta.set(CANVAS_META_TLDRAW_SCHEMA, { schemaVersion: 2, sequences: { 'com.tldraw.shape.note': 9 } });
    });
    return doc;
}

describe('upgradeCanvasDoc', () => {
    it('is at revision 4', () => {
        expect(CANVAS_SCHEMA_REVISION).toBe(4);
    });

    it.each([1, 2] as const)('carries a revision-%d document to revision 4 in one transaction with the given origin, its records untouched', (from) => {
        const doc = docAt(from);
        const before = JSON.stringify(doc.getMap(CANVAS_RECORDS_MAP).toJSON());
        const origins: unknown[] = [];
        doc.on('afterTransaction', (tx) => origins.push(tx.origin));
        const origin = { server: true };
        expect(upgradeCanvasDoc(doc, origin)).toEqual({ from, to: 4 });
        expect(origins).toEqual([origin]);
        const meta = doc.getMap(CANVAS_META_MAP);
        expect(meta.get(CANVAS_META_REVISION)).toBe(4);
        expect(meta.has(CANVAS_META_TLDRAW_SCHEMA)).toBe(false);
        expect(JSON.stringify(doc.getMap(CANVAS_RECORDS_MAP).toJSON())).toBe(before);
        const projection = projectCanvasDoc(doc);
        expect(projection.revision).toBe(4);
        expect(Object.values(projection.drops).every((n) => n === 0)).toBe(true);
    });

    it("carries a revision-3 document to revision 4 with its records and its tldraw schema as they stand (A32h: images are tldraw's own shape)", () => {
        const doc = docAt(2);
        const meta = doc.getMap(CANVAS_META_MAP);
        meta.set(CANVAS_META_REVISION, 3);
        const before = JSON.stringify([doc.getMap(CANVAS_RECORDS_MAP).toJSON(), meta.get(CANVAS_META_TLDRAW_SCHEMA)]);
        expect(upgradeCanvasDoc(doc)).toEqual({ from: 3, to: 4 });
        expect(meta.get(CANVAS_META_REVISION)).toBe(4);
        expect(JSON.stringify([doc.getMap(CANVAS_RECORDS_MAP).toJSON(), meta.get(CANVAS_META_TLDRAW_SCHEMA)])).toBe(before);
    });

    it('leaves an empty, a current and a later document alone', () => {
        const empty = new Y.Doc();
        expect(upgradeCanvasDoc(empty)).toBeNull();
        expect(empty.getMap(CANVAS_META_MAP).size).toBe(0);
        const current = docAt(1);
        upgradeCanvasDoc(current);
        expect(upgradeCanvasDoc(current)).toBeNull();
        const later = new Y.Doc();
        later.getMap(CANVAS_META_MAP).set(CANVAS_META_REVISION, CANVAS_SCHEMA_REVISION + 1);
        expect(upgradeCanvasDoc(later)).toBeNull();
        expect(later.getMap(CANVAS_META_MAP).get(CANVAS_META_REVISION)).toBe(CANVAS_SCHEMA_REVISION + 1);
    });

    it("lets a current client edit the upgraded document and state its own schema; an earlier document stays read-only", () => {
        const stale = docAt(2);
        const staleStore = headlessCanvasStore();
        const staleBinding = bindCanvas({ doc: stale, store: staleStore, editable: true });
        expect(staleBinding.status().mode).toBe('otherVersion');
        staleBinding.destroy();

        const doc = docAt(2);
        upgradeCanvasDoc(doc);
        const store = headlessCanvasStore();
        const binding = bindCanvas({ doc, store, editable: true });
        expect(binding.status().mode).toBe('editing');
        store.put([{ ...NOTE, id: 'shape:after', x: 900 } as never]);
        expect(doc.getMap(CANVAS_RECORDS_MAP).has('shape:after')).toBe(true);
        expect(doc.getMap(CANVAS_META_MAP).get(CANVAS_META_TLDRAW_SCHEMA)).toEqual(store.schema.serialize());
        binding.destroy();
    });
});
