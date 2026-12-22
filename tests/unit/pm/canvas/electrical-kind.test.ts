/**
 * The canvas kind on both sides (Islestone module A34d; Islestone's
 * `tests/unit/canvas/electrical-kind.test.ts`, sub-phase 4.6a, same licensor;
 * its owner decision 401): what an
 * electrical design and a whiteboard each admit, in the store path's
 * projection, the browser's binding (over a headless tldraw store with the
 * electrical shapes registered) and the private port's operations, and the
 * terminal binding's own rule (a conductor's end on a terminal its symbol
 * has, one binding an end).
 */
import * as Y from 'yjs';

import { applyCanvasOperations, CanvasOperationsSchema } from '@/lib/pm/canvas/operations';
import { projectCanvasDoc } from '@/lib/pm/canvas/projection';
import { CANVAS_KIND_SHAPES, CANVAS_RECORDS_MAP, kindAdmits } from '@/lib/pm/canvas/schema';
import { bindCanvas } from '@/lib/pm/canvas/yjs-binding';
import {
    ARRAY_LAYOUT,
    ARROW,
    BINDING_START,
    CONDUCTOR,
    DOCUMENT,
    ELECTRICAL_RECORDS,
    FRAME,
    GEO,
    IMAGE,
    IMAGE_ASSET,
    INVERTER,
    MULTI_LINE_DOCUMENT,
    MULTI_LINE_RECORDS,
    NOTE,
    PAGE,
    PV_STRING,
    TERMINAL_END,
    TERMINAL_START,
    TEXT,
    WORK_ITEM,
} from '../../../fixtures/pm-canvas/records';
import { headlessCanvasStore } from '../../../helpers/pm-canvas-store';

function docWith(records: ReadonlyArray<Record<string, unknown>>): Y.Doc {
    const doc = new Y.Doc();
    const map = doc.getMap<unknown>(CANVAS_RECORDS_MAP);
    doc.transact(() => {
        for (const r of records) map.set(r.id as string, r);
    });
    return doc;
}

describe('the canvas kinds', () => {
    it('admit the electrical set plus text, Frame, the work item shape and images, or the generic set', () => {
        expect([...CANVAS_KIND_SHAPES.electricalDesign].sort()).toEqual(['frame', 'image', 'islestone-array-layout', 'islestone-conductor', 'islestone-electrical', 'islestone-title-block', 'text', 'workItem']);
        expect(CANVAS_KIND_SHAPES.whiteboard).not.toContain('islestone-array-layout');
        expect(CANVAS_KIND_SHAPES.whiteboard).not.toContain('islestone-title-block');
        expect(CANVAS_KIND_SHAPES.whiteboard).not.toContain('islestone-electrical');
        expect(CANVAS_KIND_SHAPES.whiteboard).not.toContain('islestone-conductor');
        expect(kindAdmits('electricalDesign', TERMINAL_START)).toBe(true);
        expect(kindAdmits('electricalDesign', BINDING_START)).toBe(false);
        expect(kindAdmits('whiteboard', TERMINAL_START)).toBe(false);
        expect(kindAdmits('whiteboard', DOCUMENT)).toBe(true);
    });
});

describe('the projection by kind', () => {
    it('keeps an electrical design whole and its terminal bindings', () => {
        const projection = projectCanvasDoc(docWith(ELECTRICAL_RECORDS), 'electricalDesign');
        expect(projection.content.records.map((r) => r.id)).toEqual(ELECTRICAL_RECORDS.map((r) => r.id).sort());
        expect(Object.values(projection.drops).every((n) => n === 0)).toBe(true);
        // A symbol's designation and model, and a conductor's designation, are the canvas's text.
        expect(projection.texts).toEqual(expect.arrayContaining(['PV1', 'INV1', 'W1', 'Hello', 'Plan']));
        // An array layout's designation is text too.
        expect(projection.texts).toEqual(expect.arrayContaining(['Roof A']));
        // The title block's project, site and revision are text too; the designer's name is not.
        expect(projection.texts).toEqual(expect.arrayContaining(['House roof Sofia B']));
        expect(projection.texts.join(' ')).not.toContain('Ana');
        // The item shape's item and a linked symbol's item are the canvas's item mentions (A34d).
        expect(projection.workItemIds).toEqual(['cmitem1', 'cmitem2']);
    });

    it("keeps an image that names one of the canvas's own files, a scanned plan under the design (A32h)", () => {
        const held = projectCanvasDoc(docWith([...ELECTRICAL_RECORDS, IMAGE_ASSET, IMAGE]), 'electricalDesign', { embeddedIds: new Set(['att_1']) });
        expect(held.content.records.map((r) => r.id)).toEqual(expect.arrayContaining([IMAGE_ASSET.id, IMAGE.id]));
        expect(Object.values(held.drops).every((n) => n === 0)).toBe(true);
    });

    it("drops what the kind does not hold: a whiteboard's sticky and connector on an electrical design, a symbol or a layout on a whiteboard", () => {
        const electrical = projectCanvasDoc(docWith([...ELECTRICAL_RECORDS, NOTE, GEO, ARROW]), 'electricalDesign');
        expect(electrical.drops.kind).toBe(3);
        expect(electrical.content.records.map((r) => r.id)).not.toEqual(expect.arrayContaining([NOTE.id]));
        const whiteboard = projectCanvasDoc(docWith(ELECTRICAL_RECORDS), 'whiteboard');
        // Two LV symbols, the conductor, the title block, the array layout and the two bindings; the two MV symbols, their conductor and its two bindings.
        expect(whiteboard.drops.kind).toBe(12);
        expect(whiteboard.content.records.map((r) => r.id).sort()).toEqual([DOCUMENT.id, PAGE.id, FRAME.id, TEXT.id, WORK_ITEM.id].sort());
    });

    it('drops a terminal binding whose terminal the symbol does not have, whose ends are not a conductor and a symbol, or that repeats an end', () => {
        const unknownTerminal = { ...TERMINAL_END, id: 'binding:t3', props: { end: 'end', terminalId: 'mppt-2' } };
        const wrongFrom = { ...TERMINAL_START, id: 'binding:t4', fromId: TEXT.id };
        const wrongTo = { ...TERMINAL_START, id: 'binding:t5', toId: CONDUCTOR.id };
        const repeated = { ...TERMINAL_START, id: 'binding:t9' };
        const projection = projectCanvasDoc(docWith([DOCUMENT, PAGE, TEXT, PV_STRING, INVERTER, CONDUCTOR, TERMINAL_START, unknownTerminal, wrongFrom, wrongTo, repeated]), 'electricalDesign');
        expect(projection.drops.dangling).toBe(4);
        // The first binding of the start end (by id) is kept.
        expect(projection.content.records.filter((r) => r.typeName === 'binding').map((r) => r.id)).toEqual([TERMINAL_START.id]);
        // More MPPT inputs make the terminal real.
        const wider = { ...INVERTER, props: { ...INVERTER.props, mpptInputs: 2 } };
        const kept = projectCanvasDoc(docWith([DOCUMENT, PAGE, PV_STRING, wider, CONDUCTOR, unknownTerminal]), 'electricalDesign');
        expect(kept.drops.dangling).toBe(0);
    });

    it("reads a terminal binding by the drawing's line style: a core on a multi-line drawing, a whole terminal on a single-line one", () => {
        const multi = projectCanvasDoc(docWith(MULTI_LINE_RECORDS), 'electricalDesign');
        expect(multi.drops.dangling).toBe(0);
        expect(multi.content.records.map((r) => r.id)).toEqual(MULTI_LINE_RECORDS.map((r) => r.id).sort());
        // The same records on a drawing with no line style (single-line): every core binding names a terminal the symbol does not have.
        const single = projectCanvasDoc(docWith([DOCUMENT, ...MULTI_LINE_RECORDS.slice(1)]), 'electricalDesign');
        expect(single.drops.dangling).toBe(4);
        // A single-line binding on a multi-line drawing is dropped the same way.
        const mixed = projectCanvasDoc(docWith([MULTI_LINE_DOCUMENT, PAGE, PV_STRING, INVERTER, CONDUCTOR, TERMINAL_START, TERMINAL_END]), 'electricalDesign');
        expect(mixed.drops.dangling).toBe(2);
        // A core a terminal of this system does not have (an AC phase on a DC terminal) is dropped too.
        const wrongCore = { ...TERMINAL_START, props: { end: 'start', terminalId: 'dc.l1' } };
        expect(projectCanvasDoc(docWith([MULTI_LINE_DOCUMENT, PAGE, PV_STRING, INVERTER, CONDUCTOR, wrongCore]), 'electricalDesign').drops.dangling).toBe(1);
    });
});

describe('the binding by kind', () => {
    it("takes an electrical design's records from the document, refuses a sticky a peer put there, and refuses the person's own", () => {
        const doc = docWith([...ELECTRICAL_RECORDS, NOTE]);
        const store = headlessCanvasStore();
        const binding = bindCanvas({ doc, store, editable: true, kind: 'electricalDesign' });
        expect(binding.status().mode).toBe('editing');
        const drawn = store.drawing().map((r) => r.id);
        expect(drawn).toEqual(expect.arrayContaining([PV_STRING.id, INVERTER.id, CONDUCTOR.id, TERMINAL_START.id, TERMINAL_END.id, ARRAY_LAYOUT.id]));
        expect(drawn).not.toContain(NOTE.id);
        expect(binding.status().refused).toBeGreaterThanOrEqual(1);
        store.put([{ ...GEO } as never]);
        expect(doc.getMap(CANVAS_RECORDS_MAP).has(GEO.id)).toBe(false);
        store.put([{ ...INVERTER, id: 'shape:inv2', x: 400 } as never]);
        expect(doc.getMap(CANVAS_RECORDS_MAP).has('shape:inv2')).toBe(true);
        binding.destroy();
    });

    it("refuses a symbol or an array layout on a whiteboard, the person's own or a peer's", () => {
        const doc = docWith([DOCUMENT, PAGE, TEXT, PV_STRING, ARRAY_LAYOUT]);
        const store = headlessCanvasStore();
        const binding = bindCanvas({ doc, store, editable: true });
        expect(store.drawing().map((r) => r.id)).toEqual([TEXT.id]);
        store.put([{ ...INVERTER } as never]);
        expect(doc.getMap(CANVAS_RECORDS_MAP).has(INVERTER.id)).toBe(false);
        store.put([{ ...ARRAY_LAYOUT, id: 'shape:al2' } as never]);
        expect(doc.getMap(CANVAS_RECORDS_MAP).has('shape:al2')).toBe(false);
        binding.destroy();
    });
});

describe('the private port by kind', () => {
    const ops = (records: unknown[]) => CanvasOperationsSchema.parse([{ op: 'add', records }]);

    it('adds a symbol and a bound conductor to an electrical design, and refuses a sticky there', () => {
        const doc = docWith([DOCUMENT, PAGE]);
        expect(applyCanvasOperations(doc, ops([PV_STRING, INVERTER, CONDUCTOR, TERMINAL_START, TERMINAL_END, ARRAY_LAYOUT]), null, 'electricalDesign')).toEqual({ ok: true, changed: 6 });
        expect(applyCanvasOperations(doc, ops([NOTE]), null, 'electricalDesign')).toEqual({ ok: false, reason: 'KIND', id: NOTE.id });
    });

    it('refuses a symbol on a whiteboard, and a terminal binding that does not run from a conductor to a symbol', () => {
        expect(applyCanvasOperations(docWith([DOCUMENT, PAGE]), ops([INVERTER]), null, 'whiteboard')).toEqual({ ok: false, reason: 'KIND', id: INVERTER.id });
        const doc = docWith([DOCUMENT, PAGE, PV_STRING, INVERTER, CONDUCTOR]);
        expect(applyCanvasOperations(doc, ops([{ ...TERMINAL_START, fromId: INVERTER.id }]), null, 'electricalDesign')).toMatchObject({ ok: false, reason: 'NOT_ON_CANVAS' });
    });
});
