/**
 * What a copied piece of a tldraw canvas may bring to a PM canvas (Islestone
 * module A29b): the shapes it does not hold go with all they hold, every asset
 * goes, and a binding goes with either of its ends.
 */
import { keepCanvasShapes } from '@/lib/pm/canvas/paste';

import { ARROW, BINDING_END, FRAME, GEO, NOTE, WORK_ITEM } from '../../../fixtures/pm-canvas/records';

const shape = (id: string, type: string, parentId = 'page:page') => ({ id, type, parentId });
const ids = (list: ReadonlyArray<{ id: string }>) => list.map((s) => s.id);

describe('shapes copied from another tldraw canvas', () => {
    it('keeps what a canvas holds as it was, bindings and all', () => {
        const content = { shapes: [GEO, NOTE, FRAME, ARROW], bindings: [BINDING_END], rootShapeIds: [GEO.id, NOTE.id, FRAME.id, ARROW.id], assets: [], schema: { v: 2 } };
        expect(keepCanvasShapes(content)).toEqual({ content, dropped: 0 });
    });

    it('leaves out an image, its asset and the binding to it, and counts it', () => {
        const { content, dropped } = keepCanvasShapes({
            shapes: [shape('shape:a', 'geo'), shape('shape:img', 'image'), shape('shape:arrow', 'arrow')],
            bindings: [
                { type: 'arrow', fromId: 'shape:arrow', toId: 'shape:a' },
                { type: 'arrow', fromId: 'shape:arrow', toId: 'shape:img' },
                { type: 'process-edge', fromId: 'shape:arrow', toId: 'shape:a' },
            ],
            rootShapeIds: ['shape:a', 'shape:img', 'shape:arrow'],
            assets: [{ id: 'asset:1', props: { src: 'https://elsewhere.example/x.png' } }],
        });
        expect(dropped).toBe(1);
        expect(ids(content.shapes)).toEqual(['shape:a', 'shape:arrow']);
        expect(content.bindings).toEqual([{ type: 'arrow', fromId: 'shape:arrow', toId: 'shape:a' }]);
        expect(content.rootShapeIds).toEqual(['shape:a', 'shape:arrow']);
        expect(content.assets).toEqual([]);
    });

    it("keeps a work item's shape, never another canvas's of the same name (A30a)", () => {
        const other = { ...WORK_ITEM, id: 'shape:other', props: { ticket: 'https://elsewhere.example/7' } };
        const { content, dropped } = keepCanvasShapes({ shapes: [WORK_ITEM, other], rootShapeIds: [WORK_ITEM.id, other.id], assets: [] });
        expect({ kept: ids(content.shapes), roots: content.rootShapeIds, dropped }).toEqual({ kept: [WORK_ITEM.id], roots: [WORK_ITEM.id], dropped: 1 });
    });

    it('leaves out what a shape it does not hold held, at any depth, whatever the order', () => {
        const { content, dropped } = keepCanvasShapes({
            shapes: [shape('shape:deep', 'text', 'shape:frame'), shape('shape:frame', 'frame', 'shape:group'), shape('shape:group', 'group'), shape('shape:b', 'note')],
            rootShapeIds: ['shape:group', 'shape:b'],
            assets: [],
        });
        expect({ kept: ids(content.shapes), roots: content.rootShapeIds, dropped }).toEqual({ kept: ['shape:b'], roots: ['shape:b'], dropped: 3 });
    });

    it('ends on shapes that hold each other', () => {
        const loop = { shapes: [shape('shape:x', 'frame', 'shape:y'), shape('shape:y', 'frame', 'shape:x')], rootShapeIds: ['shape:x'], assets: [] };
        expect(keepCanvasShapes(loop).content.shapes).toEqual([]);
    });
});
