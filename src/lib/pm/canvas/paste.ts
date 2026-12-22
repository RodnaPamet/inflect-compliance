/**
 * What a copied piece of a tldraw canvas may bring here (Islestone module
 * A29b, A34d; the module's own). tldraw reads shapes copied from any tldraw canvas,
 * this product's process maps and tldraw.com among them, and would draw an
 * image or an embed among them, and so ask another host for it, before the
 * canvas schema refuses the record. So the shapes a canvas does not hold are
 * taken out before anything is put on it.
 *
 * An image stays when this canvas already holds its asset, so a copy within the
 * canvas works (A32h); no asset is ever brought in. Every shape the canvas's own
 * kind does not admit goes with all it holds, and a binding goes when an end of
 * it went. The properties of what stays are still the schema's to judge
 * (`yjs-binding.ts`), but those of the module's own shapes are read here: another
 * canvas may name a shape of its own the same, and tldraw would refuse the whole
 * paste over it. Client-safe and pure.
 */
import { IMAGE_SHAPE_TYPE, kindAdmits, ownPropsHold, type CanvasKind } from './schema';

/** The parts of tldraw's clipboard content (`TLContent`) this reads. */
export interface CopiedCanvasContent {
    shapes: ReadonlyArray<{ id: string; type: string; parentId: string; props?: unknown }>;
    bindings?: ReadonlyArray<{ type: string; fromId: string; toId: string }>;
    rootShapeIds: readonly string[];
    assets: readonly unknown[];
}

function holdsImage(props: unknown, hasAsset: (id: string) => boolean): boolean {
    const { assetId } = (props ?? {}) as { assetId?: unknown };
    return typeof assetId === 'string' && hasAsset(assetId);
}

/** The content with only what a canvas of this kind holds, and how many shapes were left out. `hasAsset`: this canvas holds that asset now. */
export function keepCanvasShapes<T extends CopiedCanvasContent>(content: T, kind: CanvasKind = 'whiteboard', hasAsset: (id: string) => boolean = () => false): { content: T; dropped: number } {
    const holdsShape = (shape: T['shapes'][number]) =>
        kindAdmits(kind, { typeName: 'shape', type: shape.type }) && ownPropsHold(shape.type, shape.props) && (shape.type !== IMAGE_SHAPE_TYPE || holdsImage(shape.props, hasAsset));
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
            bindings: (content.bindings ?? []).filter((b) => kindAdmits(kind, { typeName: 'binding', type: b.type }) && holds(b.fromId) && holds(b.toId)),
            rootShapeIds: content.rootShapeIds.filter(holds),
            assets: [],
        },
        dropped: content.shapes.length - shapes.length,
    };
}
