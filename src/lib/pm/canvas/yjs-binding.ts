/**
 * The canvas binding: a tldraw store kept in step with a canvas's Yjs document
 * (Islestone module A29a, A34d; Islestone's `src/lib/canvas/yjs-binding.ts`,
 * sub-phases 4.2b and 4.6a, same licensor; its ADR 0016 §3, owner decisions 387
 * and 401).
 *
 * The document holds two maps: `records`, one entry per tldraw record of the
 * document scope (the document, the page, image assets, shapes, bindings), keyed by record
 * id, each value the record as plain JSON; and `meta`, tldraw's serialised
 * store schema and the canvas schema's revision.
 *
 *   - Local changes: the store's own history, filtered to the person's
 *     changes in the document scope (`source: 'user'`, `scope: 'document'`),
 *     are parsed through the canvas schema and written in ONE Yjs transaction
 *     with this binding's origin. A record the schema refuses is not written
 *     and is put back in the store as it was (counted, `refused`). A change
 *     that would pass a cap (decision 389) writes nothing it adds and puts
 *     the added records back out of the store; the binding reports the cap
 *     and the count (`full`), which the editor shows as "This canvas is full".
 *   - Remote changes: an observer on `records` applies the changed keys
 *     through `store.mergeRemoteChanges`, so tldraw's undo history holds
 *     only the person's own changes. Each value is parsed through the canvas
 *     schema AND validated by tldraw's own store schema before it is put; a
 *     record either refuses is left out. A shape whose parent, or a binding
 *     whose ends, have not arrived yet waits until they do.
 *   - The schema check (decision 387): the first writer stores its tldraw
 *     schema and the revision in `meta`; a client whose own differ is
 *     read-only (`otherVersion`) and writes nothing, so a document is never
 *     written by two tldraw schemas.
 *   - Read-only (`readOnly`): the connection's access is `read`. A change
 *     the person makes anyway is put back from the document.
 *   - The canvas's kind (decision 401): a shape or binding it does not admit (a
 *     sticky on an electrical design, a symbol on a whiteboard) is refused as a
 *     record the schema refuses is, in and out, as the store path drops it.
 *
 * The binding never writes the store to IndexedDB or anywhere else: the
 * editor gets no `persistenceKey`. It depends on tldraw's store only through
 * the structural `CanvasStoreLike`, so the collaboration tests run it over a
 * headless `@tldraw/store` with no DOM, and it imports no tldraw code
 * (`tests/guards/pm-canvas-editor-single-seam.test.ts`).
 */
import type * as Y from 'yjs';

import { canvasOverCap, rawCanvasCounts, type CanvasOverCap } from './projection';
import {
    CANVAS_META_MAP,
    CANVAS_META_REVISION,
    CANVAS_META_TLDRAW_SCHEMA,
    CANVAS_RECORDS_MAP,
    CANVAS_SCHEMA_REVISION,
    kindAdmits,
    canvasRecordForDoc,
    canvasRecordForStore,
    parseCanvasRecord,
    TldrawStoreSchemaSchema,
    tldrawSchemaKey,
    type CanvasKind,
} from './schema';

/** A tldraw record, as far as the binding reads it. */
export interface CanvasRecordLike {
    id: string;
    typeName: string;
    [key: string]: unknown;
}

export interface CanvasStoreDiff {
    added: Record<string, CanvasRecordLike>;
    updated: Record<string, [CanvasRecordLike, CanvasRecordLike]>;
    removed: Record<string, CanvasRecordLike>;
}

/** The parts of tldraw's `Store` the binding uses (structural: no tldraw import). */
export interface CanvasStoreLike {
    listen(
        onHistory: (entry: { changes: CanvasStoreDiff; source: 'user' | 'remote' }) => void,
        filters: { source: 'user'; scope: 'document' },
    ): () => void;
    mergeRemoteChanges(fn: () => void): void;
    put(records: CanvasRecordLike[]): void;
    remove(ids: string[]): void;
    get(id: string): CanvasRecordLike | undefined;
    has(id: string): boolean;
    allRecords(): CanvasRecordLike[];
    schema: {
        serialize(): unknown;
        validateRecord(store: never, record: CanvasRecordLike, phase: 'createRecord' | 'updateRecord', before: CanvasRecordLike | null): unknown;
    };
}

/**
 * `editing`: changes are written; `readOnly`: the connection may only read;
 * `otherVersion`: the document was written with another tldraw schema or
 * canvas revision, so this client writes nothing until it is reloaded.
 */
export type CanvasBindingMode = 'editing' | 'readOnly' | 'otherVersion';

export interface CanvasBindingStatus {
    mode: CanvasBindingMode;
    /** Records the schema refused (local changes put back, remote ones left out). */
    refused: number;
    /** The cap the person's last addition would have passed, until a later addition fits. */
    full: CanvasOverCap | null;
}

export interface CanvasBinding {
    status(): CanvasBindingStatus;
    /** The connection's access changed (the server's `access` message). */
    setEditable(editable: boolean): void;
    /** Pasted shapes a canvas does not hold, left out before they reached the store (`paste.ts`). */
    noteRefused(count: number): void;
    destroy(): void;
}

/** The record types the binding syncs (the document scope tldraw holds). */
const SYNCED_TYPES = new Set(['document', 'page', 'asset', 'shape', 'binding']);
/** Applied before the rest, so a shape's page and a binding's ends exist first. */
const TYPE_ORDER: Record<string, number> = { document: 0, page: 1, asset: 2, shape: 3, binding: 4 };

export function bindCanvas(options: {
    doc: Y.Doc;
    store: CanvasStoreLike;
    editable: boolean;
    /** The canvas's own kind; a whiteboard when absent. */
    kind?: CanvasKind;
    onStatus?: (status: CanvasBindingStatus) => void;
}): CanvasBinding {
    const { doc, store, kind = 'whiteboard' } = options;
    const records = doc.getMap<unknown>(CANVAS_RECORDS_MAP);
    const meta = doc.getMap<unknown>(CANVAS_META_MAP);
    /** This binding's origin: its own transactions are not applied back. */
    const origin = { canvasBinding: true };
    const ourSchema = TldrawStoreSchemaSchema.safeParse(store.schema.serialize());
    const ourSchemaKey = ourSchema.success ? tldrawSchemaKey(ourSchema.data) : null;

    let editable = options.editable;
    let refused = 0;
    let full: CanvasOverCap | null = null;
    let destroyed = false;
    /** Remote records waiting for their parent or ends. */
    const waiting = new Map<string, CanvasRecordLike>();

    const otherVersion = (): boolean => {
        const storedSchema = meta.get(CANVAS_META_TLDRAW_SCHEMA);
        const storedRevision = meta.get(CANVAS_META_REVISION);
        if (storedSchema === undefined && storedRevision === undefined) return false;
        if (storedRevision !== CANVAS_SCHEMA_REVISION) return true;
        // The revision with no tldraw schema: the private port wrote first (`applyCanvasOperations`);
        // this client states its own schema with its first write.
        if (storedSchema === undefined) return false;
        const parsed = TldrawStoreSchemaSchema.safeParse(storedSchema);
        return ourSchemaKey === null || !parsed.success || tldrawSchemaKey(parsed.data) !== ourSchemaKey;
    };
    let mode: CanvasBindingMode = 'readOnly';
    const status = (): CanvasBindingStatus => ({ mode, refused, full });
    const report = () => {
        if (!destroyed) options.onStatus?.(status());
    };
    const recomputeMode = () => {
        const next: CanvasBindingMode = otherVersion() ? 'otherVersion' : editable ? 'editing' : 'readOnly';
        if (next !== mode) {
            mode = next;
            report();
        }
    };

    /** Write this client's schema and revision, when nobody has. */
    const claimMeta = () => {
        if (ourSchema.success && meta.get(CANVAS_META_TLDRAW_SCHEMA) === undefined) meta.set(CANVAS_META_TLDRAW_SCHEMA, ourSchema.data);
        if (meta.get(CANVAS_META_REVISION) === undefined) meta.set(CANVAS_META_REVISION, CANVAS_SCHEMA_REVISION);
    };

    /** A remote value the canvas schema and tldraw's own both accept, or `null`. */
    const accept = (key: string, value: unknown): CanvasRecordLike | null => {
        const parsed = parseCanvasRecord(value);
        if (!parsed.ok || parsed.record.id !== key || !kindAdmits(kind, parsed.record)) return null;
        // An asset names its file in the form tldraw's own validator takes (A32h).
        const record = canvasRecordForStore(parsed.record) as unknown as CanvasRecordLike;
        try {
            const before = store.get(key) ?? null;
            store.schema.validateRecord(store as never, record, before ? 'updateRecord' : 'createRecord', before);
        } catch {
            return null;
        }
        return record;
    };

    /** Put what has arrived (parents before children) and remove what went, in one remote merge. */
    const applyRemote = (keys: Iterable<string>, replaceAll: boolean) => {
        const removes: string[] = [];
        for (const key of keys) {
            const value = records.get(key);
            if (value === undefined) {
                waiting.delete(key);
                if (store.has(key)) removes.push(key);
                continue;
            }
            const record = accept(key, value);
            if (!record) {
                refused += 1;
                waiting.delete(key);
                continue;
            }
            waiting.set(key, record);
        }
        if (replaceAll) {
            const hasPage = [...records.values()].some((v) => (v as { typeName?: unknown })?.typeName === 'page');
            for (const record of store.allRecords()) {
                if (!SYNCED_TYPES.has(record.typeName) || records.has(record.id)) continue;
                if (record.typeName === 'document' || (record.typeName === 'page' && !hasPage)) continue;
                removes.push(record.id);
            }
        }
        const removing = new Set(removes);
        const placed = new Set<string>();
        const exists = (id: string) => placed.has(id) || (store.has(id) && !removing.has(id));
        const puts: CanvasRecordLike[] = [];
        // Place in rounds: each round puts what its parent or ends allow; the rest waits.
        let progress = true;
        while (progress) {
            progress = false;
            for (const record of [...waiting.values()].sort((a, b) => (TYPE_ORDER[a.typeName] ?? 9) - (TYPE_ORDER[b.typeName] ?? 9))) {
                const ready =
                    record.typeName === 'shape'
                        ? exists(record.parentId as string)
                        : record.typeName === 'binding'
                          ? exists(record.fromId as string) && exists(record.toId as string)
                          : true;
                if (!ready) continue;
                puts.push(record);
                placed.add(record.id);
                waiting.delete(record.id);
                progress = true;
            }
        }
        if (puts.length === 0 && removes.length === 0) return;
        store.mergeRemoteChanges(() => {
            const gone = removes.filter((id) => store.has(id));
            if (gone.length > 0) store.remove(gone);
            if (puts.length > 0) store.put(puts);
        });
    };

    /** Put the store back as the document has it, for the records a refused local change touched. */
    const revert = (ids: Iterable<string>) => {
        const list = [...ids];
        if (list.length === 0) return;
        queueMicrotask(() => {
            if (destroyed) return;
            store.mergeRemoteChanges(() => {
                const removes: string[] = [];
                const puts: CanvasRecordLike[] = [];
                for (const id of list) {
                    const value = records.get(id);
                    const record = value === undefined ? null : accept(id, value);
                    if (record) puts.push(record);
                    else if (store.has(id)) removes.push(id);
                }
                if (removes.length > 0) store.remove(removes);
                if (puts.length > 0) store.put(puts.sort((a, b) => (TYPE_ORDER[a.typeName] ?? 9) - (TYPE_ORDER[b.typeName] ?? 9)));
            });
        });
    };

    const onLocal = ({ changes }: { changes: CanvasStoreDiff }) => {
        if (destroyed) return;
        const touched = [...Object.keys(changes.added), ...Object.keys(changes.updated), ...Object.keys(changes.removed)];
        if (mode !== 'editing') {
            revert(touched);
            return;
        }
        const writes = new Map<string, CanvasRecordLike | undefined>();
        const putBack: string[] = [];
        let refusedNow = 0;
        const stage = (id: string, record: CanvasRecordLike) => {
            if (!SYNCED_TYPES.has(record.typeName)) return;
            const parsed = parseCanvasRecord(canvasRecordForDoc(record));
            if (parsed.ok && kindAdmits(kind, parsed.record)) writes.set(id, parsed.record as unknown as CanvasRecordLike);
            else {
                refusedNow += 1;
                putBack.push(id);
            }
        };
        for (const [id, record] of Object.entries(changes.added)) stage(id, record);
        for (const [id, [, record]] of Object.entries(changes.updated)) stage(id, record);
        for (const [id, record] of Object.entries(changes.removed)) {
            if (SYNCED_TYPES.has(record.typeName)) writes.set(id, undefined);
        }
        // The caps, before anything is written (decision 389): an addition past one writes nothing it adds.
        const adds = [...writes].filter(([id, record]) => record && !records.has(id) && (record.typeName === 'shape' || record.typeName === 'binding'));
        if (adds.length > 0) {
            const after = new Map<string, unknown>();
            for (const [id, value] of records) after.set(id, value);
            for (const [id, record] of writes) {
                if (record) after.set(id, record);
                else after.delete(id);
            }
            const over = canvasOverCap(rawCanvasCounts(after.values()));
            if (over) {
                for (const [id] of adds) {
                    writes.delete(id);
                    putBack.push(id);
                }
                full = over;
            } else {
                full = null;
            }
        }
        if (writes.size > 0) {
            doc.transact(() => {
                claimMeta();
                for (const [id, record] of writes) {
                    if (record) records.set(id, record);
                    else records.delete(id);
                }
            }, origin);
        }
        refused += refusedNow;
        revert(putBack);
        if (refusedNow > 0 || adds.length > 0) report();
    };

    const onRecords = (event: Y.YMapEvent<unknown>, transaction: Y.Transaction) => {
        if (transaction.origin === origin) return;
        applyRemote(event.keysChanged, false);
    };
    const onMeta = () => recomputeMode();

    /** An empty document, once writable, gets this client's document and page records. */
    const seed = () => {
        if (records.size > 0 || mode !== 'editing') return;
        doc.transact(() => {
            claimMeta();
            for (const record of store.allRecords()) {
                if (record.typeName !== 'document' && record.typeName !== 'page') continue;
                const parsed = parseCanvasRecord(record);
                if (parsed.ok) records.set(record.id, parsed.record);
            }
        }, origin);
    };

    // Start: take the document as it is.
    mode = otherVersion() ? 'otherVersion' : editable ? 'editing' : 'readOnly';
    if (records.size > 0) applyRemote([...records.keys()], true);
    else seed();
    records.observe(onRecords);
    meta.observe(onMeta);
    const unlisten = store.listen(onLocal, { source: 'user', scope: 'document' });
    report();

    return {
        status,
        setEditable(next: boolean) {
            editable = next;
            recomputeMode();
            seed();
        },
        noteRefused(count: number) {
            if (count <= 0) return;
            refused += count;
            report();
        },
        destroy() {
            destroyed = true;
            unlisten();
            records.unobserve(onRecords);
            meta.unobserve(onMeta);
        },
    };
}
