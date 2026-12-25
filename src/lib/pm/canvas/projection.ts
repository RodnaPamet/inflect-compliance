/**
 * The canvas projection (Islestone module A29a, A30a, A34d; Islestone's
 * `src/lib/canvas/projection.ts`, sub-phases 4.2b, 4.2c, 4.6a, 4.6d and 4.6h, same
 * licensor; its ADR 0016 §3, owner decisions 387, 389, 392, 401 and 409): what the
 * collaboration server's store path derives from a canvas's Yjs document before it
 * writes anything.
 *
 *   - Every entry of the `records` map is parsed through the canvas schema
 *     (`schema.ts`). What does not parse is dropped and COUNTED by reason,
 *     never logged with its content: a record type or shape kind the schema
 *     does not hold (`type`), a record the schema refuses (`invalid`), an entry
 *     whose key is not its record's id (`key`), a second page (`extraPage`), a
 *     shape or binding the canvas's kind does not admit (`kind`, decision 401: a
 *     whiteboard holds no symbol, an electrical design no sticky), a shape whose
 *     parent is not on the canvas (`orphan`), a binding whose ends are not
 *     both on it (`dangling`), an image's asset that names no
 *     embedded file of this canvas (`file`, where the caller knows them, A32h)
 *     and an image with no kept asset (`dangling`). An asset no kept image names
 *     is left out uncounted. A connector's binding joins an arrow to a shape. A
 *     terminal binding joins a conductor's end to a terminal its symbol has in
 *     the drawing's line style (a core on a multi-line drawing,
 *     `meta.lineStyle`), one for each end: the first by id is kept, any other is
 *     `dangling`.
 *   - The caps (decision 389) are counted over the RAW entries, so a record the
 *     schema refuses still counts against them: past one, the projection names
 *     it (`over`) and the store path refuses the store.
 *   - `content` is the content projection (`PageContent.contentJson`): the
 *     revision, tldraw's store schema as the document's `meta` holds it, and
 *     the validated records sorted by id.
 *   - `workItemIds` are the work items the kept work item shapes hold and the
 *     kept symbols are linked to, sorted and once each, for "Mentioned in pages
 *     and canvases" (`PageItemMention`).
 *   - `texts` are the shapes' texts in reading order, for `plainText`: each
 *     top-level shape by its position (top to bottom, then left to right), a
 *     frame followed by what it holds in the same order, then the connectors'
 *     labels; a list in a shape's text is a line an item with its bullet or
 *     number, indented by level (`richTextPlainText`, decision 505). The store
 *     path sanitises each before joining them.
 *
 * Pure: a Yjs document in, data out. The browser reads its live document's
 * texts through it when the editor cannot draw it.
 */
import type * as Y from 'yjs';

import { lineStyleOf, symbolTerminals } from '@/lib/pm/electrical/multi-line';
import { CONDUCTOR_SHAPE_TYPE, ELECTRICAL_SHAPE_TYPE, TERMINAL_BINDING_TYPE, type ElectricalShapeProps } from '@/lib/pm/electrical/spec';

import {
    CANVAS_LIMITS,
    CANVAS_META_MAP,
    CANVAS_META_REVISION,
    CANVAS_META_TLDRAW_SCHEMA,
    CANVAS_RECORDS_MAP,
    CANVAS_SCHEMA_REVISION,
    kindAdmits,
    canvasAttachmentIdOf,
    IMAGE_SHAPE_TYPE,
    parseCanvasRecord,
    shapeText,
    TldrawStoreSchemaSchema,
    WORK_ITEM_SHAPE_TYPE,
    type CanvasAssetRecord,
    type CanvasBindingRecord,
    type CanvasCap,
    type CanvasContent,
    type CanvasKind,
    type CanvasRecord,
    type CanvasShapeRecord,
    type TldrawStoreSchema,
} from './schema';

export type CanvasDropReason = 'type' | 'invalid' | 'key' | 'extraPage' | 'kind' | 'orphan' | 'dangling' | 'file';
export type CanvasDrops = Record<CanvasDropReason, number>;

/** What a projection is checked against beyond the schema (A32h): the canvas's own embedded files, which the store path reads. */
export interface CanvasProjectionChecks {
    embeddedIds?: ReadonlySet<string>;
}

export interface CanvasOverCap {
    cap: CanvasCap;
    count: number;
    limit: number;
}

export interface CanvasProjection {
    content: CanvasContent;
    texts: string[];
    drops: CanvasDrops;
    /** The raw counts the caps are measured on. */
    counts: { shapes: number; bindings: number; workItemShapes: number };
    /** The work items the kept work item shapes hold and the kept symbols are linked to, sorted, once each. */
    workItemIds: string[];
    /** The first cap the document is past, or `null`. */
    over: CanvasOverCap | null;
    /** The revision the document's `meta` names (`null` when unset or unreadable). */
    revision: number | null;
}

export function emptyCanvasDrops(): CanvasDrops {
    return { type: 0, invalid: 0, key: 0, extraPage: 0, kind: 0, orphan: 0, dangling: 0, file: 0 };
}

/** The first cap `counts` is past, or `null` (decision 389). */
export function canvasOverCap(counts: CanvasProjection['counts']): CanvasOverCap | null {
    if (counts.shapes > CANVAS_LIMITS.shapes) return { cap: 'shapes', count: counts.shapes, limit: CANVAS_LIMITS.shapes };
    if (counts.bindings > CANVAS_LIMITS.bindings) return { cap: 'bindings', count: counts.bindings, limit: CANVAS_LIMITS.bindings };
    if (counts.workItemShapes > CANVAS_LIMITS.workItemShapes) return { cap: 'workItemShapes', count: counts.workItemShapes, limit: CANVAS_LIMITS.workItemShapes };
    return null;
}

/** The raw counts of a records map's entries, by their stated type (never parsed). */
export function rawCanvasCounts(entries: Iterable<unknown>): CanvasProjection['counts'] {
    let shapes = 0;
    let bindings = 0;
    let workItemShapes = 0;
    for (const value of entries) {
        const typeName = value && typeof value === 'object' ? (value as { typeName?: unknown }).typeName : undefined;
        if (typeName === 'shape') {
            shapes += 1;
            if ((value as { type?: unknown }).type === WORK_ITEM_SHAPE_TYPE) workItemShapes += 1;
        } else if (typeName === 'binding') bindings += 1;
    }
    return { shapes, bindings, workItemShapes };
}

function readMeta(doc: Y.Doc): { schema: TldrawStoreSchema | null; revision: number | null } {
    const meta = doc.getMap<unknown>(CANVAS_META_MAP);
    const parsed = TldrawStoreSchemaSchema.safeParse(meta.get(CANVAS_META_TLDRAW_SCHEMA));
    const revision = meta.get(CANVAS_META_REVISION);
    return {
        schema: parsed.success ? parsed.data : null,
        revision: typeof revision === 'number' && Number.isInteger(revision) && revision > 0 ? revision : null,
    };
}

const byPosition = (a: CanvasShapeRecord, b: CanvasShapeRecord) => a.y - b.y || a.x - b.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Project a canvas's Yjs document. `kind` (`Page.canvasKind`) decides the shapes
 * and bindings admitted (decision 401).
 */
export function projectCanvasDoc(doc: Y.Doc, kind: CanvasKind = 'whiteboard', checks: CanvasProjectionChecks = {}): CanvasProjection {
    const drops = emptyCanvasDrops();
    const recordsMap = doc.getMap<unknown>(CANVAS_RECORDS_MAP);
    const counts = rawCanvasCounts(recordsMap.values());

    let document: CanvasRecord | null = null;
    let page: CanvasRecord | null = null;
    const shapes = new Map<string, CanvasShapeRecord>();
    const bindings: CanvasBindingRecord[] = [];
    const assets = new Map<string, CanvasAssetRecord>();
    // Sorted keys: the projection never depends on the map's insertion order.
    for (const key of [...recordsMap.keys()].sort()) {
        const parsed = parseCanvasRecord(recordsMap.get(key));
        if (!parsed.ok) {
            drops[parsed.reason] += 1;
            continue;
        }
        const record = parsed.record;
        if (record.id !== key) {
            drops.key += 1;
            continue;
        }
        switch (record.typeName) {
            case 'document':
                document = record;
                break;
            case 'page':
                if (page) drops.extraPage += 1;
                else page = record;
                break;
            case 'shape':
                if (kindAdmits(kind, record)) shapes.set(record.id, record);
                else drops.kind += 1;
                break;
            case 'binding':
                if (kindAdmits(kind, record)) bindings.push(record);
                else drops.kind += 1;
                break;
            case 'asset':
                if (!checks.embeddedIds || checks.embeddedIds.has(canvasAttachmentIdOf(record.props.src)!)) assets.set(record.id, record);
                else drops.file += 1;
                break;
        }
    }
    // An image with no kept asset draws nothing.
    for (const shape of [...shapes.values()]) {
        if (shape.type !== IMAGE_SHAPE_TYPE || assets.has(shape.props.assetId)) continue;
        shapes.delete(shape.id);
        drops.dangling += 1;
    }

    // Keep the shapes whose parent chain ends at the canvas's page.
    const kept = new Map<string, CanvasShapeRecord>();
    const reaches = (shape: CanvasShapeRecord, seen: Set<string>): boolean => {
        if (page && shape.parentId === page.id) return true;
        const parent = shapes.get(shape.parentId);
        if (!parent || seen.has(parent.id)) return false;
        seen.add(parent.id);
        return reaches(parent, seen);
    };
    for (const shape of shapes.values()) {
        if (reaches(shape, new Set([shape.id]))) kept.set(shape.id, shape);
        else drops.orphan += 1;
    }
    // In id order (the map's keys were sorted), so "the first for an end" is stable.
    const lineStyle = lineStyleOf(document?.meta);
    const boundEnds = new Set<string>();
    const joins = (b: CanvasBindingRecord): boolean => {
        const from = kept.get(b.fromId);
        const to = kept.get(b.toId);
        if (!from || !to) return false;
        if (b.type !== TERMINAL_BINDING_TYPE) return from.type === 'arrow';
        const end = `${b.fromId} ${b.props.end}`;
        if (from.type !== CONDUCTOR_SHAPE_TYPE || to.type !== ELECTRICAL_SHAPE_TYPE || boundEnds.has(end)) return false;
        if (!symbolTerminals(to.props as ElectricalShapeProps, lineStyle).some((t) => t.id === b.props.terminalId)) return false;
        boundEnds.add(end);
        return true;
    };
    const keptBindings = bindings.filter((b) => {
        const ok = joins(b);
        if (!ok) drops.dangling += 1;
        return ok;
    });

    const drawn = new Set([...kept.values()].flatMap((s) => (s.type === IMAGE_SHAPE_TYPE ? [s.props.assetId] : [])));
    const records: CanvasRecord[] = [
        ...(document ? [document] : []),
        ...(page ? [page] : []),
        ...[...assets.values()].filter((a) => drawn.has(a.id)),
        ...kept.values(),
        ...keptBindings,
    ].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

    const { schema, revision } = readMeta(doc);
    return {
        content: { revision: CANVAS_SCHEMA_REVISION, schema, records },
        texts: canvasTexts(kept.values(), page?.id ?? null),
        workItemIds: [...new Set([...kept.values()].flatMap(linkedWorkItemIds))].sort(),
        drops,
        counts,
        over: canvasOverCap(counts),
        revision,
    };
}

/** The work item a shape names: a work item shape's own, or the one a symbol is linked to. */
function linkedWorkItemIds(shape: CanvasShapeRecord): string[] {
    if (shape.type === WORK_ITEM_SHAPE_TYPE) return [shape.props.workItemId];
    const id = shape.type === ELECTRICAL_SHAPE_TYPE ? (shape.props as ElectricalShapeProps).workItemId : undefined;
    return id ? [id] : [];
}

/** The shapes in reading order (see the header): each parent's from top to bottom, then left to right, what a shape holds after it, the connectors last. */
export function canvasReadingOrder(shapes: Iterable<CanvasShapeRecord>, pageId: string | null): CanvasShapeRecord[] {
    const children = new Map<string, CanvasShapeRecord[]>();
    const arrows: CanvasShapeRecord[] = [];
    for (const shape of shapes) {
        if (shape.type === 'arrow') {
            arrows.push(shape);
            continue;
        }
        const list = children.get(shape.parentId) ?? [];
        list.push(shape);
        children.set(shape.parentId, list);
    }
    const out: CanvasShapeRecord[] = [];
    const walk = (parentId: string) => {
        for (const shape of (children.get(parentId) ?? []).sort(byPosition)) {
            out.push(shape);
            walk(shape.id);
        }
    };
    if (pageId) walk(pageId);
    return [...out, ...arrows.sort(byPosition)];
}

/** The shapes' texts in reading order; empty texts left out. */
export function canvasTexts(shapes: Iterable<CanvasShapeRecord>, pageId: string | null): string[] {
    return canvasReadingOrder(shapes, pageId)
        .map((shape) => shapeText(shape).trim())
        .filter((text) => text !== '');
}

/** How many records a projection dropped in all (the store's log line). */
export function canvasDropTotal(drops: CanvasDrops): number {
    return Object.values(drops).reduce((n, v) => n + v, 0);
}
