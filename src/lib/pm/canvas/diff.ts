/**
 * What changed between two versions of a canvas (Islestone module A30b;
 * Islestone's `src/lib/canvas/diff.ts`, sub-phase 4.2d, same licensor, itself
 * adapted from this repository's `src/lib/processes/canvas-diff.ts`; its owner
 * decision 395).
 *
 * Two sets of records in, each shape's and each connector end's class out, by
 * record id (tldraw's ids persist across versions), with a summary:
 *
 *   - `added`, `removed`: in the newer alone, in the older alone.
 *   - `moved`: a shape in both of which only the place (x, y, rotation) changed.
 *   - `modified`: in both, anything else changed.
 *   - `unchanged`.
 *
 * The document and page records are not compared. Pure and client-safe.
 */
import { TERMINAL_BINDING_TYPE } from '../electrical/spec';
import { stableJson } from './restore';
import { shapeText, WORK_ITEM_SHAPE_TYPE, type CanvasBindingRecord, type CanvasRecord, type CanvasShapeRecord } from './schema';

export type DiffClass = 'added' | 'removed' | 'moved' | 'modified' | 'unchanged';

export interface CanvasDiff {
    shapes: Map<string, DiffClass>;
    bindings: Map<string, DiffClass>;
    summary: {
        shapesAdded: number;
        shapesRemoved: number;
        shapesMoved: number;
        shapesModified: number;
        bindingsAdded: number;
        bindingsRemoved: number;
        bindingsModified: number;
    };
}

const EPSILON = 0.5;
const differs = (a: number, b: number) => Math.abs(a - b) > EPSILON;

/** A shape with its place taken out: what is left must match for a move. */
function withoutPlace(shape: CanvasShapeRecord): Record<string, unknown> {
    const { x: _x, y: _y, rotation: _rotation, ...rest } = shape as CanvasShapeRecord & { rotation?: number };
    return rest;
}

function classifyShape(a: CanvasShapeRecord, b: CanvasShapeRecord): DiffClass {
    const ra = (a as { rotation?: number }).rotation ?? 0;
    const rb = (b as { rotation?: number }).rotation ?? 0;
    const placeChanged = differs(a.x, b.x) || differs(a.y, b.y) || Math.abs(ra - rb) > 1e-6;
    const restChanged = stableJson(withoutPlace(a)) !== stableJson(withoutPlace(b));
    if (!placeChanged && !restChanged) return 'unchanged';
    if (placeChanged && !restChanged) return 'moved';
    return 'modified';
}

function classifyBinding(a: CanvasBindingRecord, b: CanvasBindingRecord): DiffClass {
    return stableJson(a) === stableJson(b) ? 'unchanged' : 'modified';
}

function split(records: Iterable<CanvasRecord>): { shapes: Map<string, CanvasShapeRecord>; bindings: Map<string, CanvasBindingRecord> } {
    const shapes = new Map<string, CanvasShapeRecord>();
    const bindings = new Map<string, CanvasBindingRecord>();
    for (const r of records) {
        if (r.typeName === 'shape') shapes.set(r.id, r as CanvasShapeRecord);
        else if (r.typeName === 'binding') bindings.set(r.id, r as CanvasBindingRecord);
    }
    return { shapes, bindings };
}

/** The diff from `base` (the older version) to `next` (the newer). */
export function computeCanvasDiff(base: Iterable<CanvasRecord>, next: Iterable<CanvasRecord>): CanvasDiff {
    const a = split(base);
    const b = split(next);
    const shapes = new Map<string, DiffClass>();
    const bindings = new Map<string, DiffClass>();
    const summary = { shapesAdded: 0, shapesRemoved: 0, shapesMoved: 0, shapesModified: 0, bindingsAdded: 0, bindingsRemoved: 0, bindingsModified: 0 };

    for (const [id, shape] of a.shapes) {
        const after = b.shapes.get(id);
        if (!after) {
            shapes.set(id, 'removed');
            summary.shapesRemoved += 1;
            continue;
        }
        const c = classifyShape(shape, after);
        shapes.set(id, c);
        if (c === 'moved') summary.shapesMoved += 1;
        if (c === 'modified') summary.shapesModified += 1;
    }
    for (const id of b.shapes.keys()) {
        if (a.shapes.has(id)) continue;
        shapes.set(id, 'added');
        summary.shapesAdded += 1;
    }

    for (const [id, binding] of a.bindings) {
        const after = b.bindings.get(id);
        if (!after) {
            bindings.set(id, 'removed');
            summary.bindingsRemoved += 1;
            continue;
        }
        const c = classifyBinding(binding, after);
        bindings.set(id, c);
        if (c === 'modified') summary.bindingsModified += 1;
    }
    for (const id of b.bindings.keys()) {
        if (a.bindings.has(id)) continue;
        bindings.set(id, 'added');
        summary.bindingsAdded += 1;
    }

    return { shapes, bindings, summary };
}

/** Did anything change? */
export function hasCanvasChanges(diff: CanvasDiff): boolean {
    return Object.values(diff.summary).some((n) => n > 0);
}

/** A changed record in the list of changes. */
export interface CanvasDiffRow {
    id: string;
    cls: Exclude<DiffClass, 'unchanged'>;
    /** The shape's type, a connector's end, or a conductor's (A34d). */
    kind: CanvasShapeRecord['type'] | 'end' | 'conductorEnd';
    /** Its words on one line, at most 120 characters; empty for an item's shape, which has none of its own. */
    text: string;
    workItemId: string | null;
}

const ROW_ORDER: ReadonlyArray<DiffClass> = ['added', 'removed', 'moved', 'modified'];
const ROW_TEXT_MAX = 120;

/** The changed records in the classes' order, then by their words: a removed one as the older version had it, any other as the newer has it. */
export function canvasDiffRows(diff: CanvasDiff, base: Iterable<CanvasRecord>, next: Iterable<CanvasRecord>): CanvasDiffRow[] {
    const byId = new Map([...base, ...next].map((r) => [r.id as string, r] as const));
    const rows = [...diff.shapes, ...diff.bindings].flatMap(([id, cls]): CanvasDiffRow[] => {
        const record = byId.get(id);
        if (cls === 'unchanged' || !record) return [];
        if (record.typeName !== 'shape') return [{ id, cls, kind: (record as CanvasBindingRecord).type === TERMINAL_BINDING_TYPE ? 'conductorEnd' : 'end', text: '', workItemId: null }];
        const shape = record as CanvasShapeRecord;
        return [
            {
                id,
                cls,
                kind: shape.type,
                text: Array.from(shapeText(shape).replace(/\s+/g, ' ').trim()).slice(0, ROW_TEXT_MAX).join(''),
                workItemId: shape.type === WORK_ITEM_SHAPE_TYPE ? shape.props.workItemId : null,
            },
        ];
    });
    return rows.sort((a, b) => ROW_ORDER.indexOf(a.cls) - ROW_ORDER.indexOf(b.cls) || a.text.localeCompare(b.text) || (a.id < b.id ? -1 : 1));
}
