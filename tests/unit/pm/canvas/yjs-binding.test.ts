/**
 * The canvas binding over headless tldraw stores (Islestone module A29a;
 * Islestone's `tests/unit/canvas/yjs-binding.test.ts`, sub-phase 4.2b, same
 * licensor; its decision 387): two clients relayed through their Yjs documents
 * converge, the schema refuses forged records both ways, a different tldraw
 * schema is read-only, and a cap is held before anything is written.
 */
import * as Y from 'yjs';

import { bindCanvas, type CanvasBinding, type CanvasRecordLike } from '@/lib/pm/canvas/yjs-binding';
import { CANVAS_LIMITS, CANVAS_META_MAP, CANVAS_META_TLDRAW_SCHEMA, CANVAS_RECORDS_MAP, canvasRecordForStore } from '@/lib/pm/canvas/schema';
import { headlessCanvasStore, type HeadlessCanvasStore } from '../../../helpers/pm-canvas-store';
import { ARROW, BINDING_END, BINDING_START, FRAME, GEO, IMAGE, IMAGE_ASSET, NOTE, richText, TEXT } from '../../../fixtures/pm-canvas/records';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function relay(a: Y.Doc, b: Y.Doc): { pause(): void; resume(): void } {
    let paused = false;
    const queue: Array<[Y.Doc, Uint8Array]> = [];
    const send = (to: Y.Doc) => (update: Uint8Array, origin: unknown) => {
        if (origin === 'relay') return;
        if (paused) queue.push([to, update]);
        else Y.applyUpdate(to, update, 'relay');
    };
    a.on('update', send(b));
    b.on('update', send(a));
    // The sync a provider runs on connect: each side takes what the other already holds.
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a), 'relay');
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b), 'relay');
    return {
        pause: () => {
            paused = true;
        },
        resume: () => {
            paused = false;
            for (const [to, update] of queue.splice(0)) Y.applyUpdate(to, update, 'relay');
        },
    };
}

interface Client {
    doc: Y.Doc;
    store: HeadlessCanvasStore;
    binding: CanvasBinding;
}
function client(editable = true, doc = new Y.Doc()): Client {
    const store = headlessCanvasStore();
    return { doc, store, binding: bindCanvas({ doc, store, editable }) };
}
const put = (c: Client, ...records: ReadonlyArray<Record<string, unknown>>) => c.store.put(records as unknown as CanvasRecordLike[]);

describe('bindCanvas', () => {
    it('two clients converge on shapes, positions and bindings', async () => {
        const a = client();
        const b = client();
        relay(a.doc, b.doc);
        put(a, NOTE, GEO);
        put(b, TEXT, ARROW);
        put(a, BINDING_START, BINDING_END);
        put(b, { ...NOTE, x: 999 });
        await flush();
        expect(b.store.drawing()).toEqual(a.store.drawing());
        expect(a.store.drawing().map((r) => r.id)).toEqual(['binding:b1', 'binding:b2', 'shape:arrow1', 'shape:geo1', 'shape:note1', 'shape:text1']);
        expect((a.store.get(NOTE.id) as unknown as { x: number }).x).toBe(999);
        a.store.remove([GEO.id]);
        await flush();
        expect(b.store.has(GEO.id)).toBe(false);
        expect(b.store.drawing()).toEqual(a.store.drawing());
    });

    it("carries an image with its asset, whose file each store and the document name in their own form (A32h)", async () => {
        const a = client();
        const b = client();
        relay(a.doc, b.doc);
        put(a, canvasRecordForStore(IMAGE_ASSET), IMAGE);
        await flush();
        expect(a.doc.getMap(CANVAS_RECORDS_MAP).get(IMAGE_ASSET.id)).toEqual(IMAGE_ASSET);
        expect(b.store.get(IMAGE_ASSET.id)).toMatchObject({ props: { src: 'asset:att_1' } });
        expect(b.store.drawing()).toEqual(a.store.drawing());
        // An asset with an address never reaches the document, nor another person's canvas.
        put(a, { ...IMAGE_ASSET, id: 'asset:far', props: { ...IMAGE_ASSET.props, src: 'https://elsewhere.example/x.png' } });
        await flush();
        expect({ doc: a.doc.getMap(CANVAS_RECORDS_MAP).has('asset:far'), own: a.store.has('asset:far'), other: b.store.has('asset:far') }).toEqual({ doc: false, own: false, other: false });
    });

    it('converges after interleaved offline edits', async () => {
        const a = client();
        const b = client();
        const link = relay(a.doc, b.doc);
        put(a, NOTE, GEO, FRAME);
        await flush();
        link.pause();
        put(a, { ...NOTE, x: 1, y: 2 }, TEXT);
        put(b, { ...NOTE, props: { ...NOTE.props, richText: richText('Changed offline') } });
        b.store.remove([FRAME.id]);
        put(b, ARROW, BINDING_START);
        link.resume();
        await flush();
        expect(b.store.drawing()).toEqual(a.store.drawing());
        expect(a.store.has(FRAME.id)).toBe(false);
        expect(a.doc.getMap(CANVAS_RECORDS_MAP).toJSON()).toEqual(b.doc.getMap(CANVAS_RECORDS_MAP).toJSON());
    });

    it('a client joining later takes the canvas as the document holds it', async () => {
        const a = client();
        put(a, NOTE, GEO, ARROW, BINDING_START);
        await flush();
        const late = client(true, new Y.Doc());
        Y.applyUpdate(late.doc, Y.encodeStateAsUpdate(a.doc));
        const joined = client(true, late.doc);
        expect(joined.store.drawing()).toEqual(a.store.drawing());
    });

    it('never applies a forged remote record, and puts back a refused local one', async () => {
        const a = client();
        const b = client();
        relay(a.doc, b.doc);
        // A forged client writes the document directly.
        a.doc.getMap(CANVAS_RECORDS_MAP).set('shape:forged', { ...GEO, id: 'shape:forged', props: { ...GEO.props, url: 'javascript:alert(1)' } });
        a.doc.getMap(CANVAS_RECORDS_MAP).set('asset:x', { id: 'asset:x', typeName: 'asset' });
        await flush();
        expect(b.store.has('shape:forged')).toBe(false);
        expect(b.binding.status().refused).toBe(2);
        // A local record past the text cap is not written and leaves the store.
        put(b, { ...NOTE, id: 'shape:long', props: { ...NOTE.props, richText: richText('x'.repeat(CANVAS_LIMITS.textPerShape + 1)) } });
        await flush();
        expect(b.doc.getMap(CANVAS_RECORDS_MAP).has('shape:long')).toBe(false);
        expect(b.store.has('shape:long')).toBe(false);
    });

    it('a shape that arrives before its parent waits for it', async () => {
        const a = client();
        const b = client();
        const inFrame = { ...NOTE, id: 'shape:child', parentId: FRAME.id };
        a.doc.getMap(CANVAS_RECORDS_MAP).set(inFrame.id, inFrame);
        relay(a.doc, b.doc);
        expect(b.store.has(inFrame.id)).toBe(false);
        a.doc.getMap(CANVAS_RECORDS_MAP).set(FRAME.id, FRAME);
        await flush();
        expect(b.store.has(inFrame.id)).toBe(true);
    });

    it('is read-only, and writes nothing, against a document written with another tldraw schema', async () => {
        const a = client();
        put(a, NOTE);
        await flush();
        const stored = a.doc.getMap(CANVAS_META_MAP).get(CANVAS_META_TLDRAW_SCHEMA) as { sequences: Record<string, number> };
        a.doc.getMap(CANVAS_META_MAP).set(CANVAS_META_TLDRAW_SCHEMA, { ...stored, sequences: { ...stored.sequences, 'com.tldraw.shape.note': 99 } });
        expect(a.binding.status().mode).toBe('otherVersion');
        const before = Y.encodeStateVector(a.doc);
        put(a, GEO);
        await flush();
        expect(Y.encodeStateVector(a.doc)).toEqual(before);
        expect(a.store.has(GEO.id)).toBe(false);
    });

    it('a read-only connection writes nothing and its changes are put back', async () => {
        const a = client();
        put(a, NOTE);
        await flush();
        const reader = client(false, new Y.Doc());
        relay(a.doc, reader.doc);
        const before = Y.encodeStateVector(reader.doc);
        put(reader, { ...NOTE, x: 500 }, GEO);
        await flush();
        expect(Y.encodeStateVector(reader.doc)).toEqual(before);
        expect((reader.store.get(NOTE.id) as unknown as { x: number }).x).toBe(NOTE.x);
        expect(reader.store.has(GEO.id)).toBe(false);
        reader.binding.setEditable(true);
        put(reader, { ...NOTE, x: 500 });
        await flush();
        expect((a.store.get(NOTE.id) as unknown as { x: number }).x).toBe(500);
    });

    it('holds the shape cap before writing, and says so (decision 389)', async () => {
        const a = client();
        const notes = Array.from({ length: CANVAS_LIMITS.shapes }, (_, i) => ({ ...NOTE, id: `shape:n${i}` }));
        put(a, ...notes);
        await flush();
        expect(a.binding.status().full).toBeNull();
        put(a, TEXT);
        await flush();
        expect(a.binding.status().full).toEqual({ cap: 'shapes', count: CANVAS_LIMITS.shapes + 1, limit: CANVAS_LIMITS.shapes });
        expect(a.doc.getMap(CANVAS_RECORDS_MAP).has(TEXT.id)).toBe(false);
        expect(a.store.has(TEXT.id)).toBe(false);
    });
});
