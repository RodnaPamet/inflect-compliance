/**
 * "Tidy up": a canvas's shapes laid out in layers, left to right or top to
 * bottom (Islestone module A30c, A34d; Islestone's `src/lib/canvas/auto-layout.ts`
 * and `components/canvas/auto-layout-host.ts`, sub-phases 4.2d and 4.6a, same
 * licensor, both adapted from this repository's process canvas; its owner decisions 381 and
 * 522). The layout itself is that canvas's own
 * (`src/lib/processes/canvas-auto-layout.ts`, dagre), which keeps a group's
 * centre where it was; this file decides what is a group and what moves.
 *
 *   - The scope: the selection when it holds two shapes or more, else the whole
 *     canvas.
 *   - The groups: the shapes directly on the canvas, and each frame's own,
 *     laid out inside their frame. The deepest go first: a frame grows to hold
 *     its tidied children, never shrinks, and is then laid out at its new size.
 *   - What moves: every shape but a connector or a conductor, which follow
 *     their ends, and a locked shape, which stays and counts for nothing. What
 *     orders them: each connector or conductor bound at both ends, lifted to the
 *     shapes of the group that hold those ends.
 *   - One change of the canvas and one step to undo.
 *
 * It names no tldraw: the editor is typed by what is read of it. Loaded with
 * `import()` by the editor when a person tidies, so dagre is in no first load.
 */
import type { TERMINAL_BINDING_TYPE } from '@/lib/pm/electrical/spec';
import { computeAutoLayout, type AutoLayoutDirection } from '@/lib/processes/canvas-auto-layout';

import { isLine, isPlaced, LINES } from './lines';

export type TidyDirection = AutoLayoutDirection;

/** A shape to place: its id, top-left and size. */
export interface TidyNode {
    id: string;
    x: number;
    y: number;
    w: number;
    h: number;
}

/** A size that can be used; a shape with none measures nothing. */
const length = (n: number): number => (Number.isFinite(n) && n > 0 ? n : 0);

/** One group's new places by shape id, its centre kept; the same whatever order the shapes come in. Fewer than two stay. */
export function placeGroup(nodes: readonly TidyNode[], edges: ReadonlyArray<{ source: string; target: string }>, direction: TidyDirection): Map<string, { x: number; y: number }> {
    if (nodes.length < 2) return new Map();
    const sized = [...nodes]
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .map(({ id, x, y, w, h }) => ({ id, position: { x, y }, style: length(w) > 0 && length(h) > 0 ? { width: w, height: h } : null }));
    const ordered = edges.filter((e) => e.source !== e.target).map((e) => ({ id: `${e.source} ${e.target}`, ...e }));
    // Naming every shape is what makes the layout keep the group's centre.
    return new Map(Object.entries(computeAutoLayout(sized, ordered, direction, new Set(nodes.map((n) => n.id))).positions));
}

/** Room left between a frame's edge and the children a tidy puts in it (decision 522). */
export const FRAME_PADDING = 24;

/** A frame's size after a tidy, and how far its tidied children move to start inside it. */
export interface FrameFit {
    w: number;
    h: number;
    dx: number;
    dy: number;
}

/**
 * Keep a frame's tidied children inside it (decision 522).
 * `tidied` are the children the tidy placed, `others` the frame's children it
 * left where they are, all in the frame's own coordinates. The tidied group
 * moves right (down) only when it would start left of (above) the frame's
 * edge, to start at the padding; the frame then grows to the right and down
 * to hold every child with the padding, and a frame already large enough
 * keeps its size.
 */
export function fitFrameToChildren(frame: { w: number; h: number }, tidied: readonly TidyNode[], others: readonly TidyNode[] = []): FrameFit {
    const w0 = length(frame.w);
    const h0 = length(frame.h);
    if (tidied.length === 0) return { w: w0, h: h0, dx: 0, dy: 0 };
    const minX = Math.min(...tidied.map((n) => n.x));
    const minY = Math.min(...tidied.map((n) => n.y));
    const dx = minX < 0 ? FRAME_PADDING - minX : 0;
    const dy = minY < 0 ? FRAME_PADDING - minY : 0;
    let right = 0;
    let bottom = 0;
    for (const n of tidied) {
        right = Math.max(right, n.x + dx + length(n.w));
        bottom = Math.max(bottom, n.y + dy + length(n.h));
    }
    for (const n of others) {
        right = Math.max(right, n.x + length(n.w));
        bottom = Math.max(bottom, n.y + length(n.h));
    }
    return {
        w: right > w0 ? right + FRAME_PADDING : w0,
        h: bottom > h0 ? bottom + FRAME_PADDING : h0,
        dx,
        dy,
    };
}

interface ShapeLike {
    id: string;
    type: string;
    x: number;
    y: number;
    parentId: string;
    isLocked?: boolean;
    /** A frame's own size (`props.w`, `props.h`); other shapes are read by their bounds. */
    props?: { w?: number; h?: number };
}
interface BindingLike {
    fromId: string;
    toId: string;
    props: { terminal?: unknown; end?: unknown };
}
/** The editor, as far as "Tidy up" reads and writes it. */
export interface TidyEditorLike {
    getCurrentPageShapes(): ShapeLike[];
    getSelectedShapes(): ShapeLike[];
    getShapePageBounds(id: never): { w: number; h: number } | undefined;
    getBindingsFromShape(shape: never, type: 'arrow' | typeof TERMINAL_BINDING_TYPE): BindingLike[];
    markHistoryStoppingPoint(name?: string): unknown;
    run(fn: () => void): unknown;
    updateShapes(partials: never): unknown;
}

export type TidyUpScope = 'selection' | 'canvas';

/** The selection's shapes to tidy, or the whole canvas when fewer than two that can be placed are selected. */
export function tidyUpScope(editor: TidyEditorLike): TidyUpScope {
    return editor.getSelectedShapes().filter(isPlaced).length >= 2 ? 'selection' : 'canvas';
}

/** Lay out the canvas or the selection (see the header); answers how many shapes moved or grew. */
export function runTidyUp(editor: TidyEditorLike, direction: AutoLayoutDirection): number {
    const all = editor.getCurrentPageShapes();
    const byId = new Map(all.map((s) => [s.id, s] as const));
    const scope = tidyUpScope(editor);
    const chosen = new Set((scope === 'selection' ? editor.getSelectedShapes() : all).filter(isPlaced).map((s) => s.id));

    // The groups: each parent's chosen children.
    const groups = new Map<string, ShapeLike[]>();
    for (const shape of all) {
        if (!chosen.has(shape.id)) continue;
        const list = groups.get(shape.parentId) ?? [];
        list.push(shape);
        groups.set(shape.parentId, list);
    }
    /** The shape of `parentId`'s group holding `id` (itself or an ancestor), or `null`. */
    const holder = (id: string, parentId: string): string | null => {
        for (let s = byId.get(id); s; s = byId.get(s.parentId)) {
            if (s.parentId === parentId) return s.id;
        }
        return null;
    };
    /** How many shapes stand above `id` (the page is 0). */
    const depth = (id: string): number => {
        let n = 0;
        for (let s = byId.get(id); s; s = byId.get(s.parentId)) n += 1;
        return n;
    };
    const connectors = all.flatMap((line) => {
        const how = LINES[line.type];
        if (!how) return [];
        const ends = editor.getBindingsFromShape(line as never, how.binding);
        const start = ends.find((b) => b.props[how.end] === 'start')?.toId;
        const end = ends.find((b) => b.props[how.end] === 'end')?.toId;
        return start && end ? [{ start, end }] : [];
    });

    /** Every change by shape id: a new position, a frame's new size, or both. */
    const updates = new Map<string, { id: string; type: string; x?: number; y?: number; props?: { w: number; h: number } }>();
    const grown = new Map<string, { w: number; h: number }>();
    const sizeOf = (s: ShapeLike): { w: number; h: number } => {
        const g = grown.get(s.id);
        if (g) return g;
        const bounds = editor.getShapePageBounds(s.id as never);
        return { w: bounds?.w ?? 0, h: bounds?.h ?? 0 };
    };
    const at = (s: ShapeLike) => {
        const u = updates.get(s.id);
        return { x: u?.x ?? s.x, y: u?.y ?? s.y };
    };
    // The deepest groups first, so a frame grown for its children is laid out in its parent at its new size.
    const ordered = [...groups].sort((a, b) => depth(b[0]) - depth(a[0]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    for (const [parentId, shapes] of ordered) {
        if (shapes.length < 2) continue;
        const nodes: TidyNode[] = shapes.map((s) => ({ id: s.id, x: s.x, y: s.y, ...sizeOf(s) }));
        const members = new Set(shapes.map((s) => s.id));
        const edges: Array<{ source: string; target: string }> = [];
        for (const c of connectors) {
            const source = holder(c.start, parentId);
            const target = holder(c.end, parentId);
            if (source && target && members.has(source) && members.has(target)) edges.push({ source, target });
        }
        const placed = placeGroup(nodes, edges, direction);
        const parent = byId.get(parentId);
        let shift = { dx: 0, dy: 0 };
        if (parent?.type === 'frame' && placed.size > 0) {
            // The frame grows to hold its tidied children and never shrinks (decision 522).
            const tidied = nodes.map((n) => ({ ...n, ...(placed.get(n.id) ?? {}) }));
            const others = all
                .filter((s) => s.parentId === parentId && !isLine(s) && !members.has(s.id))
                .map((s) => ({ id: s.id, ...at(s), ...sizeOf(s) }));
            const frameSize = { w: parent.props?.w ?? sizeOf(parent).w, h: parent.props?.h ?? sizeOf(parent).h };
            const fit = fitFrameToChildren(frameSize, tidied, others);
            shift = { dx: fit.dx, dy: fit.dy };
            if (fit.w !== frameSize.w || fit.h !== frameSize.h) {
                grown.set(parent.id, { w: fit.w, h: fit.h });
                updates.set(parent.id, { ...updates.get(parent.id), id: parent.id, type: parent.type, props: { w: fit.w, h: fit.h } });
            }
        }
        for (const [id, p] of placed) {
            const shape = byId.get(id)!;
            const x = p.x + shift.dx;
            const y = p.y + shift.dy;
            if (Math.abs(shape.x - x) < 0.5 && Math.abs(shape.y - y) < 0.5) continue;
            updates.set(id, { ...updates.get(id), id, type: shape.type, x, y });
        }
    }
    if (updates.size > 0) {
        // A stopping point first, so one undo takes back exactly the tidy (tldraw undoes to the last mark).
        editor.markHistoryStoppingPoint('tidy-up');
        editor.run(() => editor.updateShapes([...updates.values()] as never));
    }
    return updates.size;
}
