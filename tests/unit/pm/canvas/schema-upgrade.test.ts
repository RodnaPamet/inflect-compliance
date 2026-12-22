/**
 * The canvas schema's upgrade (Islestone module A30a; Islestone's
 * `tests/unit/canvas/schema-upgrade.test.ts`, sub-phase 4.2c, same licensor;
 * its decision 387, "an upgrade carries a tested transform run by the server"): a revision-1 document is
 * carried to revision 2 whole, in one transaction, and a revision-2 client's
 * binding then edits it and states its own tldraw schema.
 */
import * as Y from 'yjs';

import { projectCanvasDoc } from '@/lib/pm/canvas/projection';
import { CANVAS_META_MAP, CANVAS_META_REVISION, CANVAS_META_TLDRAW_SCHEMA, CANVAS_RECORDS_MAP, CANVAS_SCHEMA_REVISION } from '@/lib/pm/canvas/schema';
import { upgradeCanvasDoc } from '@/lib/pm/canvas/schema-upgrade';
import { bindCanvas } from '@/lib/pm/canvas/yjs-binding';
import { DOCUMENT, NOTE, PAGE, TEXT } from '../../../fixtures/pm-canvas/records';
import { headlessCanvasStore } from '../../../helpers/pm-canvas-store';

/** A document as A29's binding left it: revision 1 and its tldraw schema. */
function revisionOne(): Y.Doc {
    const doc = new Y.Doc();
    const records = doc.getMap<unknown>(CANVAS_RECORDS_MAP);
    const meta = doc.getMap<unknown>(CANVAS_META_MAP);
    doc.transact(() => {
        for (const r of [DOCUMENT, PAGE, TEXT, NOTE]) records.set(r.id, r);
        meta.set(CANVAS_META_REVISION, 1);
        meta.set(CANVAS_META_TLDRAW_SCHEMA, { schemaVersion: 2, sequences: { 'com.tldraw.shape.note': 9 } });
    });
    return doc;
}

describe('upgradeCanvasDoc', () => {
    it('is at revision 2', () => {
        expect(CANVAS_SCHEMA_REVISION).toBe(2);
    });

    it('carries a revision-1 document to revision 2 in one transaction with the given origin, its records untouched', () => {
        const doc = revisionOne();
        const before = JSON.stringify(doc.getMap(CANVAS_RECORDS_MAP).toJSON());
        const origins: unknown[] = [];
        doc.on('afterTransaction', (tx) => origins.push(tx.origin));
        const origin = { server: true };
        expect(upgradeCanvasDoc(doc, origin)).toEqual({ from: 1, to: 2 });
        expect(origins).toEqual([origin]);
        const meta = doc.getMap(CANVAS_META_MAP);
        expect(meta.get(CANVAS_META_REVISION)).toBe(2);
        expect(meta.has(CANVAS_META_TLDRAW_SCHEMA)).toBe(false);
        expect(JSON.stringify(doc.getMap(CANVAS_RECORDS_MAP).toJSON())).toBe(before);
        expect(projectCanvasDoc(doc).revision).toBe(2);
    });

    it('leaves an empty, a current and a later document alone', () => {
        const empty = new Y.Doc();
        expect(upgradeCanvasDoc(empty)).toBeNull();
        expect(empty.getMap(CANVAS_META_MAP).size).toBe(0);
        const current = revisionOne();
        upgradeCanvasDoc(current);
        expect(upgradeCanvasDoc(current)).toBeNull();
        const later = new Y.Doc();
        later.getMap(CANVAS_META_MAP).set(CANVAS_META_REVISION, 3);
        expect(upgradeCanvasDoc(later)).toBeNull();
        expect(later.getMap(CANVAS_META_MAP).get(CANVAS_META_REVISION)).toBe(3);
    });

    it("lets a revision-2 client edit the upgraded document and state its own schema; a revision-1 document stays read-only", () => {
        const stale = revisionOne();
        const staleStore = headlessCanvasStore();
        const staleBinding = bindCanvas({ doc: stale, store: staleStore, editable: true });
        expect(staleBinding.status().mode).toBe('otherVersion');
        staleBinding.destroy();

        const doc = revisionOne();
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
