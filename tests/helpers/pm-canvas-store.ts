/**
 * A headless tldraw store for the canvas binding's tests (Islestone module
 * A29a; Islestone's `tests/helpers/canvas-store.ts`, sub-phase 4.2b, same
 * licensor): `@tldraw/store` over tldraw 3.15.6's own default shape and binding
 * schemas (`@tldraw/tlschema`, both tldraw's own dependencies), no editor and no
 * DOM, with the module's work item shape (A30a) registered as the editor's shape
 * util registers it, so the binding is driven exactly as the editor's store drives it. A `put`
 * outside `mergeRemoteChanges` is the person's own change (`source: 'user'`).
 */
import { Store } from '@tldraw/store';
import { createTLSchema, defaultBindingSchemas, defaultShapeSchemas } from '@tldraw/tlschema';

import { WORK_ITEM_SHAPE_PROPS, WORK_ITEM_SHAPE_TYPE } from '@/lib/pm/canvas/schema';
import type { CanvasRecordLike, CanvasStoreLike } from '@/lib/pm/canvas/yjs-binding';

export type HeadlessCanvasStore = CanvasStoreLike & {
    /** Every shape and binding, sorted by id, as plain JSON with sorted keys (the convergence tests compare these). */
    drawing(): CanvasRecordLike[];
};

/** The same value with every object's keys in order, so two equal records stringify alike. */
function sortKeys(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(sortKeys);
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.keys(value).sort().map((k) => [k, sortKeys((value as Record<string, unknown>)[k])]));
    }
    return value;
}

/** The schema tldraw builds for the canvas's editor. */
export const canvasTLSchema = () =>
    createTLSchema({ shapes: { ...defaultShapeSchemas, [WORK_ITEM_SHAPE_TYPE]: { props: WORK_ITEM_SHAPE_PROPS } }, bindings: defaultBindingSchemas });

export function headlessCanvasStore(): HeadlessCanvasStore {
    const schema = canvasTLSchema();
    const store = new Store({ schema, props: { defaultName: '', assets: {} as never, onMount() {} } });
    (store as unknown as { ensureStoreIsUsable(): void }).ensureStoreIsUsable();
    const like = store as unknown as HeadlessCanvasStore;
    like.drawing = () =>
        store
            .allRecords()
            .filter((r) => r.typeName === 'shape' || r.typeName === 'binding')
            .map((r) => sortKeys(JSON.parse(JSON.stringify(r))) as CanvasRecordLike)
            .sort((a, b) => (a.id < b.id ? -1 : 1));
    return like;
}
