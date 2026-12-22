/**
 * The pure planning behind work items on a canvas (Islestone module A30a;
 * Islestone's `tests/unit/canvas/work-items.test.ts`, sub-phase 4.2c, same
 * licensor; its decisions 392 to 394): a shape's proposed
 * title, the cap's room, where new item shapes go, the conversion of shapes
 * into item shapes with their connectors kept, a connector's two items and
 * what a pasted text names.
 */
import { CANVAS_LIMITS, WORK_ITEM_SHAPE_SIZE } from '@/lib/pm/canvas/schema';
import {
    CANVAS_ITEM_TITLE_MAX,
    type ConvertibleBinding,
    type ConvertibleShape,
    connectorItems,
    gridPlacement,
    isConvertibleShapeType,
    itemShapeRoom,
    pastedItem,
    planConversion,
    proposedTitle,
} from '@/lib/pm/canvas/work-items';

function shape(id: string, type: string, over: Partial<ConvertibleShape> = {}): ConvertibleShape {
    return { id, type, x: 10, y: 20, rotation: 0, index: 'a1', parentId: 'page:page', isLocked: false, opacity: 1, props: {}, meta: {}, ...over };
}
function arrowEnd(id: string, arrowId: string, toId: string, terminal: 'start' | 'end'): ConvertibleBinding {
    return { id, type: 'arrow', fromId: arrowId, toId, props: { terminal, isPrecise: false }, meta: {} };
}

describe('a proposed title', () => {
    it('joins the lines, makes white space one and trims', () => {
        expect(proposedTitle('  Write\n\n the   brief\t ')).toBe('Write the brief');
        expect(proposedTitle('   ')).toBe('');
    });

    it('is cut to the limit in whole characters, never half a pair', () => {
        const long = '😀'.repeat(CANVAS_ITEM_TITLE_MAX + 5);
        const title = proposedTitle(long);
        expect(Array.from(title)).toHaveLength(CANVAS_ITEM_TITLE_MAX);
        expect(title.endsWith('😀')).toBe(true);
    });

    it('reads only stickies, text and geo shapes', () => {
        expect(['note', 'text', 'geo'].every(isConvertibleShapeType)).toBe(true);
        expect(['arrow', 'frame', 'draw', 'line', 'workItem'].some(isConvertibleShapeType)).toBe(false);
    });
});

describe('the cap\'s room and the placement', () => {
    it('is what is left of the item shapes cap, never below zero', () => {
        expect(itemShapeRoom(0)).toBe(CANVAS_LIMITS.workItemShapes);
        expect(itemShapeRoom(CANVAS_LIMITS.workItemShapes - 3)).toBe(3);
        expect(itemShapeRoom(CANVAS_LIMITS.workItemShapes + 10)).toBe(0);
    });

    it('places new item shapes in a grid centred on the point, none overlapping', () => {
        expect(gridPlacement({ x: 0, y: 0 }, 0)).toEqual([]);
        const one = gridPlacement({ x: 1000, y: 500 }, 1);
        expect(one).toEqual([{ x: 1000 - WORK_ITEM_SHAPE_SIZE.w / 2, y: 500 - WORK_ITEM_SHAPE_SIZE.h / 2 }]);
        const nine = gridPlacement({ x: 0, y: 0 }, 9);
        expect(nine).toHaveLength(9);
        expect(new Set(nine.map((p) => `${p.x},${p.y}`)).size).toBe(9);
        const overlapping = nine.flatMap((a, i) =>
            nine.slice(i + 1).filter((b) => Math.abs(a.x - b.x) < WORK_ITEM_SHAPE_SIZE.w && Math.abs(a.y - b.y) < WORK_ITEM_SHAPE_SIZE.h),
        );
        expect(overlapping).toEqual([]);
        // Three columns of three: centred, so the middle one sits on the point.
        const xs = nine.map((p) => p.x + WORK_ITEM_SHAPE_SIZE.w / 2);
        const ys = nine.map((p) => p.y + WORK_ITEM_SHAPE_SIZE.h / 2);
        expect((Math.min(...xs) + Math.max(...xs)) / 2).toBe(0);
        expect((Math.min(...ys) + Math.max(...ys)) / 2).toBe(0);
    });
});

describe('the conversion of shapes into item shapes (decision 393)', () => {
    it('puts each item shape where its shape was, at its size, order, parent and rotation, and rebinds its connectors', () => {
        const shapes = new Map<string, ConvertibleShape>([
            ['shape:a', shape('shape:a', 'geo', { x: 5, y: 6, rotation: 0.5, index: 'a3', parentId: 'shape:frame', opacity: 0.5, props: { w: 300, h: 100, growY: 20 } })],
            ['shape:b', shape('shape:b', 'text', { x: 7, y: 8, props: { w: 8 } })],
        ]);
        const bindings = [
            arrowEnd('binding:1', 'shape:arrow', 'shape:a', 'start'),
            arrowEnd('binding:2', 'shape:arrow', 'shape:b', 'end'),
            arrowEnd('binding:3', 'shape:other', 'shape:elsewhere', 'end'),
        ];
        let n = 0;
        const plan = planConversion(
            [
                { shapeId: 'shape:a', workItemId: 'wi-a' },
                { shapeId: 'shape:b', workItemId: 'wi-b' },
                { shapeId: 'shape:gone', workItemId: 'wi-gone' },
            ],
            shapes,
            bindings,
            () => `shape:new${++n}`,
        );
        expect(plan.create).toEqual([
            { id: 'shape:new1', type: 'workItem', x: 5, y: 6, rotation: 0.5, index: 'a3', parentId: 'shape:frame', isLocked: false, opacity: 0.5, props: { workItemId: 'wi-a', w: 300, h: 120 }, meta: {} },
            // A text's width is its words', a sticky has none: the card's own size.
            { id: 'shape:new2', type: 'workItem', x: 7, y: 8, rotation: 0, index: 'a1', parentId: 'page:page', isLocked: false, opacity: 1, props: { workItemId: 'wi-b', ...WORK_ITEM_SHAPE_SIZE }, meta: {} },
        ]);
        expect(plan.remove).toEqual(['shape:a', 'shape:b']);
        expect(plan.rebind.map((b) => [b.id, b.fromId, b.toId, b.props.terminal])).toEqual([
            ['binding:1', 'shape:arrow', 'shape:new1', 'start'],
            ['binding:2', 'shape:arrow', 'shape:new2', 'end'],
        ]);
        // A shape deleted while the dialog was open: its item waits for "Place them".
        expect(plan.skipped).toEqual(['wi-gone']);
    });

    it('changes nothing when no shape is left', () => {
        const plan = planConversion([{ shapeId: 'shape:a', workItemId: 'wi-a' }], new Map(), [arrowEnd('binding:1', 'shape:arrow', 'shape:a', 'end')], () => 'shape:x');
        expect(plan).toEqual({ create: [], remove: [], rebind: [], skipped: ['wi-a'] });
    });
});

describe('a connector\'s two items (decision 394)', () => {
    const shapes = new Map([
        ['shape:i1', { type: 'workItem', props: { workItemId: 'wi-1' } }],
        ['shape:i2', { type: 'workItem', props: { workItemId: 'wi-2' } }],
        ['shape:i1b', { type: 'workItem', props: { workItemId: 'wi-1' } }],
        ['shape:note', { type: 'note', props: {} }],
    ]);

    it('reads start blocks end when both ends are item shapes', () => {
        const ends = [arrowEnd('binding:s', 'shape:arrow', 'shape:i1', 'start'), arrowEnd('binding:e', 'shape:arrow', 'shape:i2', 'end')];
        expect(connectorItems('shape:arrow', ends, shapes)).toEqual({ fromItemId: 'wi-1', toItemId: 'wi-2' });
        const flipped = [arrowEnd('binding:s', 'shape:arrow', 'shape:i2', 'start'), arrowEnd('binding:e', 'shape:arrow', 'shape:i1', 'end')];
        expect(connectorItems('shape:arrow', flipped, shapes)).toEqual({ fromItemId: 'wi-2', toItemId: 'wi-1' });
    });

    it('is nothing for a loose end, another kind of shape or one item twice', () => {
        expect(connectorItems('shape:arrow', [arrowEnd('binding:s', 'shape:arrow', 'shape:i1', 'start')], shapes)).toBeNull();
        expect(
            connectorItems('shape:arrow', [arrowEnd('binding:s', 'shape:arrow', 'shape:i1', 'start'), arrowEnd('binding:e', 'shape:arrow', 'shape:note', 'end')], shapes),
        ).toBeNull();
        expect(
            connectorItems('shape:arrow', [arrowEnd('binding:s', 'shape:arrow', 'shape:i1', 'start'), arrowEnd('binding:e', 'shape:arrow', 'shape:i1b', 'end')], shapes),
        ).toBeNull();
        // Another arrow's ends are not this one's.
        expect(
            connectorItems('shape:arrow', [arrowEnd('binding:s', 'shape:other', 'shape:i1', 'start'), arrowEnd('binding:e', 'shape:other', 'shape:i2', 'end')], shapes),
        ).toBeNull();
    });
});

describe('what a pasted text names', () => {
    const here = { origin: 'https://app.test', tenantSlug: 'acme' };

    it('a key on its own, in upper case (decision 131)', () => {
        expect(pastedItem(' ISL-123 ', here)).toEqual({ kind: 'key', key: 'ISL-123' });
        expect(pastedItem('isl-123', here)).toBeNull();
        expect(pastedItem('ISL-123 and more', here)).toBeNull();
        expect(pastedItem('I-1', here)).toBeNull();
    });

    it('an item page\'s URL on this origin in this workspace, by key or id', () => {
        expect(pastedItem('https://app.test/t/acme/pm/work-items/ISL-7', here)).toEqual({ kind: 'key', key: 'ISL-7' });
        expect(pastedItem('https://app.test/t/acme/pm/work-items/isl-7?tab=activity#c1', here)).toEqual({ kind: 'key', key: 'ISL-7' });
        expect(pastedItem('https://app.test/t/acme/pm/work-items/cmitem0001/', here)).toEqual({ kind: 'id', id: 'cmitem0001' });
    });

    it('nothing for another origin, workspace or page, or a path that goes on', () => {
        expect(pastedItem('https://example.com/t/acme/pm/work-items/ISL-7', here)).toBeNull();
        expect(pastedItem('https://app.test/t/other/pm/work-items/ISL-7', here)).toBeNull();
        expect(pastedItem('https://app.test/t/acme/pm/pages/ISL-7', here)).toBeNull();
        expect(pastedItem('https://app.test/t/acme/pm/work-items/ISL-7/time', here)).toBeNull();
        expect(pastedItem('https://app.test/t/acme/work-items/ISL-7', here)).toBeNull();
        expect(pastedItem('https://app.test/t/acme/pm/work-items/%E0%A4%A', here)).toBeNull();
        expect(pastedItem('Write the brief', here)).toBeNull();
    });
});
