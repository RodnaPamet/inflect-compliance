/**
 * What a copied piece of a tldraw canvas may bring here (Islestone module
 * A29b; the module's own). tldraw reads shapes copied from any tldraw canvas,
 * this product's process maps and tldraw.com among them, and would draw an
 * image or an embed among them, and so ask another host for it, before the
 * canvas schema refuses the record. So the shapes a canvas does not hold are
 * taken out before anything is put on it.
 *
 * Every asset goes, every shape of another kind goes with all it holds, and a
 * binding goes when an end of it went. The properties of what stays are still
 * the schema's to judge (`yjs-binding.ts`), but a work item shape's (A30a) are
 * read here: another canvas may name a shape of its own the same, and tldraw
 * would refuse the whole paste over it. Client-safe and pure.
 */
import { CANVAS_SHAPE_TYPES, isWorkItemShapeProps, WORK_ITEM_SHAPE_TYPE } from './schema';

/** The parts of tldraw's clipboard content (`TLContent`) this reads. */
export interface CopiedCanvasContent {
    shapes: ReadonlyArray<{ id: string; type: string; parentId: string; props?: unknown }>;
    bindings?: ReadonlyArray<{ type: string; fromId: string; toId: string }>;
    rootShapeIds: readonly string[];
    assets: readonly unknown[];
}

const HELD: ReadonlySet<string> = new Set(CANVAS_SHAPE_TYPES);
const holdsShape = (shape: CopiedCanvasContent['shapes'][number]) => HELD.has(shape.type) && (shape.type !== WORK_ITEM_SHAPE_TYPE || isWorkItemShapeProps(shape.props));

/** The content with only what a canvas holds, and how many shapes were left out. */
export function keepCanvasShapes<T extends CopiedCanvasContent>(content: T): { content: T; dropped: number } {
    const byId = new Map(content.shapes.map((shape) => [shape.id, shape]));
    const kept = new Map<string, boolean>();
    const keeps = (id: string, below: readonly string[] = []): boolean => {
        const known = kept.get(id);
        if (known !== undefined) return known;
        const shape = byId.get(id)!;
        // A shape that names itself above itself belongs nowhere.
        const keep = holdsShape(shape) && !below.includes(id) && (!byId.has(shape.parentId) || keeps(shape.parentId, [...below, id]));
        kept.set(id, keep);
        return keep;
    };
    const shapes = content.shapes.filter((shape) => keeps(shape.id));
    const holds = (id: string) => byId.has(id) && keeps(id);
    return {
        content: {
            ...content,
            shapes,
            bindings: (content.bindings ?? []).filter((b) => b.type === 'arrow' && holds(b.fromId) && holds(b.toId)),
            rootShapeIds: content.rootShapeIds.filter(holds),
            assets: [],
        },
        dropped: content.shapes.length - shapes.length,
    };
}
