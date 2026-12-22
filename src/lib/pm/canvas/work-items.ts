/**
 * Work items on a canvas (Islestone module A30a; Islestone's
 * `src/lib/canvas/work-items.ts`, sub-phase 4.2c, same licensor; its owner
 * decisions 392 to 394): the limits and the pure planning the editor, the
 * dialogs and the server share. No tldraw code and no database: the editor
 * (`CanvasEditor.tsx`) turns a plan into changes of its store.
 */
import { parseKey } from '@/app-layer/domain/pm/work-item-key';

import type { WorkItemAffordances, WorkItemViewConfig } from '../work-items/types';
import { CANVAS_LIMITS, WORK_ITEM_SHAPE_SIZE, WORK_ITEM_SHAPE_TYPE } from './schema';

/** A row's title, as the dialog proposes it and the route takes it (decision 393). */
export const CANVAS_ITEM_TITLE_MAX = 200;

/** Most shapes one "Create work items" turns into items (decision 393). */
export const CANVAS_CREATE_ITEMS_MAX = 100;

/** The shape kinds "Create work items" reads a title from (decision 393: stickies, text and geo shapes). */
export const CANVAS_CONVERTIBLE_SHAPE_TYPES = ['note', 'text', 'geo'] as const;
export type CanvasConvertibleShapeType = (typeof CANVAS_CONVERTIBLE_SHAPE_TYPES)[number];

export function isConvertibleShapeType(type: string): type is CanvasConvertibleShapeType {
    return (CANVAS_CONVERTIBLE_SHAPE_TYPES as readonly string[]).includes(type);
}

/**
 * A proposed title from a shape's plain text: its lines joined by a space,
 * runs of white space made one, trimmed, then cut to `CANVAS_ITEM_TITLE_MAX`
 * characters (whole code points, never half a pair).
 */
export function proposedTitle(text: string): string {
    const flat = text.replace(/\s+/g, ' ').trim();
    const chars = Array.from(flat);
    return chars.length > CANVAS_ITEM_TITLE_MAX ? chars.slice(0, CANVAS_ITEM_TITLE_MAX).join('').trimEnd() : flat;
}

/** How many more item shapes a canvas holding `current` may take (decision 389). */
export function itemShapeRoom(current: number): number {
    return Math.max(0, CANVAS_LIMITS.workItemShapes - current);
}

/** Where `count` new item shapes go around a point (the viewport's centre): a grid, left to right. */
export function gridPlacement(center: { x: number; y: number }, count: number, gap = 24): Array<{ x: number; y: number }> {
    if (count <= 0) return [];
    const columns = Math.min(count, Math.max(1, Math.ceil(Math.sqrt(count))));
    const rows = Math.ceil(count / columns);
    const width = columns * WORK_ITEM_SHAPE_SIZE.w + (columns - 1) * gap;
    const height = rows * WORK_ITEM_SHAPE_SIZE.h + (rows - 1) * gap;
    const left = center.x - width / 2;
    const top = center.y - height / 2;
    return Array.from({ length: count }, (_, i) => ({
        x: Math.round(left + (i % columns) * (WORK_ITEM_SHAPE_SIZE.w + gap)),
        y: Math.round(top + Math.floor(i / columns) * (WORK_ITEM_SHAPE_SIZE.h + gap)),
    }));
}

/** The shape of a record the conversion reads and writes: tldraw's, narrowed to what it needs. */
export interface ConvertibleShape {
    id: string;
    type: string;
    x: number;
    y: number;
    rotation: number;
    index: string;
    parentId: string;
    isLocked: boolean;
    opacity: number;
    props: Record<string, unknown>;
    meta: Record<string, unknown>;
}

export interface ConvertibleBinding {
    id: string;
    type: string;
    fromId: string;
    toId: string;
    props: Record<string, unknown>;
    meta: Record<string, unknown>;
}

export interface ConversionPlan {
    /** The new item shapes, at each old shape's place and size. */
    create: ConvertibleShape[];
    /** The old shapes' ids, removed after the new ones are made. */
    remove: string[];
    /** Each arrow binding to an old shape, pointed at its new one (decision 393: "keeping its connectors"). */
    rebind: ConvertibleBinding[];
}

/** A drawn shape's own size; a sticky or a text has none that suits a card, so its card has the default. */
function sizeOf(shape: ConvertibleShape): { w: number; h: number } {
    const { w, h, growY } = shape.props;
    if (shape.type !== 'geo' || typeof w !== 'number' || typeof h !== 'number' || w <= 0 || h <= 0) return { ...WORK_ITEM_SHAPE_SIZE };
    return { w, h: h + (typeof growY === 'number' ? growY : 0) };
}

/**
 * Turn shapes into item shapes (decision 393): each pair names an old
 * shape and the item made from it. The new shape takes the old one's place,
 * size, parent, order and rotation, under a fresh id (`newId`), and every
 * binding that ended on the old shape is moved to the new one. A pair whose
 * shape is gone (deleted while the dialog was open) is skipped: its item
 * stays unplaced, for "Place them".
 */
export function planConversion(
    pairs: ReadonlyArray<{ shapeId: string; workItemId: string }>,
    shapes: ReadonlyMap<string, ConvertibleShape>,
    bindings: readonly ConvertibleBinding[],
    newId: () => string,
): ConversionPlan & { skipped: string[] } {
    const create: ConvertibleShape[] = [];
    const remove: string[] = [];
    const skipped: string[] = [];
    const renamed = new Map<string, string>();
    for (const pair of pairs) {
        const old = shapes.get(pair.shapeId);
        if (!old) {
            skipped.push(pair.workItemId);
            continue;
        }
        const id = newId();
        create.push({
            id,
            type: WORK_ITEM_SHAPE_TYPE,
            x: old.x,
            y: old.y,
            rotation: old.rotation,
            index: old.index,
            parentId: old.parentId,
            isLocked: false,
            opacity: old.opacity,
            props: { workItemId: pair.workItemId, ...sizeOf(old) },
            meta: {},
        });
        remove.push(old.id);
        renamed.set(old.id, id);
    }
    const rebind = bindings
        .filter((b) => b.type === 'arrow' && renamed.has(b.toId))
        .map((b) => ({ ...b, toId: renamed.get(b.toId)! }));
    return { create, remove, rebind, skipped };
}

/** The two items a connector joins, when both its ends are item shapes (decision 394), else `null`. */
export function connectorItems(
    arrowId: string,
    bindings: readonly ConvertibleBinding[],
    shapes: ReadonlyMap<string, { type: string; props: Record<string, unknown> }>,
): { fromItemId: string; toItemId: string } | null {
    const ends = bindings.filter((b) => b.type === 'arrow' && b.fromId === arrowId);
    const start = ends.find((b) => b.props.terminal === 'start');
    const end = ends.find((b) => b.props.terminal === 'end');
    if (!start || !end) return null;
    const itemOf = (shapeId: string) => {
        const s = shapes.get(shapeId);
        return s && s.type === WORK_ITEM_SHAPE_TYPE && typeof s.props.workItemId === 'string' ? s.props.workItemId : null;
    };
    const fromItemId = itemOf(start.toId);
    const toItemId = itemOf(end.toId);
    if (!fromItemId || !toItemId || fromItemId === toItemId) return null;
    return { fromItemId, toItemId };
}

/** What a canvas offers its viewer beyond drawing (`canvasAffordances`, asked on the server). */
export interface CanvasAffordances {
    /** "Add work item", and a pasted or dropped key or item address. */
    placeItems: boolean;
    /** "Create work items" from selected shapes. */
    createWorkItems: boolean;
    /** "Make it a dependency" on a connector between two work item shapes. */
    addDependencies: boolean;
    /** "Tidy up": the shapes laid out in layers (A30c). */
    tidyUp: boolean;
    /** "Export": the drawing as a PNG or SVG file, recorded (A30c). */
    export: boolean;
}

/** What one row of "Create work items" is made from: a shape, or a line of an electrical design's bill of materials (A34f, by its key). */
export type CanvasItemSource = { shapeId: string } | { line: string };
export type CanvasItemRow = CanvasItemSource & { title: string };

/** One item "Create work items" made, and what it was made from. */
export type CanvasCreatedItem = CanvasItemSource & { workItemId: string; key: string; title: string };

/** A pasted text that names an item: its key, or the id or key in an item page's address. */
export type PastedItem = { kind: 'key'; key: string } | { kind: 'id'; id: string };

const ITEM_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The item a pasted text names, or `null`: a key on its own in upper case (as
 * decision 131 links keys in text), or an item page's address on this origin
 * in this workspace (`/t/<slug>/pm/work-items/<key or id>`, a query or a
 * fragment ignored). Whether it is an item the person may see is the server's
 * answer, never this function's.
 */
export function pastedItem(text: string, here: { origin: string; tenantSlug: string }): PastedItem | null {
    const trimmed = text.trim();
    if (trimmed.length === 0 || trimmed.length > 2_000) return null;
    if (trimmed === trimmed.toUpperCase() && parseKey(trimmed)) return { kind: 'key', key: trimmed };
    let parts: string[];
    try {
        const url = new URL(trimmed);
        if (url.origin !== here.origin) return null;
        parts = url.pathname.replace(/\/$/, '').split('/').map(decodeURIComponent);
    } catch {
        return null;
    }
    const [root, t, slug, pm, list, segment, ...rest] = parts;
    if (root !== '' || t !== 't' || slug !== here.tenantSlug || pm !== 'pm' || list !== 'work-items' || !segment || rest.length > 0) return null;
    if (parseKey(segment)) return { kind: 'key', key: segment.toUpperCase() };
    return ITEM_ID.test(segment) ? { kind: 'id', id: segment } : null;
}

/** What a canvas's page hands its editor, read on the server. */
export interface CanvasPageItems {
    affordances: CanvasAffordances;
    /** A project canvas's project; `null` on a workspace canvas. */
    projectId: string | null;
    /** The workspace's work configuration, only where "Create work items" is offered. */
    create: { config: WorkItemViewConfig; affordances: WorkItemAffordances } | null;
    /** An electrical design's panel is shown beside it (A34e): the canvas is one and the workspace's setting is on. */
    electrical: boolean;
}
