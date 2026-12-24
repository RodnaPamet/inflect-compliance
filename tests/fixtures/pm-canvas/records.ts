/**
 * Canvas records as tldraw 3.15.6 writes them, one per shape kind, a binding,
 * the document and the page (Islestone module A29a, A30a; Islestone's
 * `tests/fixtures/canvas/records.ts`, sub-phase 4.2b, same licensor). Each is
 * valid under tldraw's own validators (`@tldraw/tlschema`) and under the canvas
 * schema (`tests/unit/pm/canvas/schema.test.ts` asserts both), so the two
 * allowlists are held to each other. Plain data.
 */
const base = { rotation: 0, index: 'a1', parentId: 'page:page', isLocked: false, opacity: 1, meta: {} };

export const richText = (text: string) => ({
    type: 'doc',
    content: [{ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] }],
});

export const DOCUMENT = { id: 'document:document', typeName: 'document', gridSize: 10, name: '', meta: {} };
export const PAGE = { id: 'page:page', typeName: 'page', name: 'Page 1', index: 'a1', meta: {} };

export const TEXT = {
    ...base, id: 'shape:text1', typeName: 'shape', type: 'text', x: 10, y: 20,
    props: { color: 'black', size: 'm', font: 'draw', textAlign: 'start', w: 8, richText: richText('Hello'), scale: 1, autoSize: true },
};
export const NOTE = {
    ...base, id: 'shape:note1', typeName: 'shape', type: 'note', x: 200, y: 20, index: 'a2',
    props: {
        color: 'yellow', labelColor: 'black', size: 'm', font: 'draw', fontSizeAdjustment: 0, align: 'middle',
        verticalAlign: 'middle', growY: 0, url: '', richText: richText('A sticky'), scale: 1,
    },
};
export const GEO = {
    ...base, id: 'shape:geo1', typeName: 'shape', type: 'geo', x: 400, y: 20, index: 'a3',
    props: {
        geo: 'rectangle', dash: 'draw', url: 'https://example.com/a', w: 100, h: 80, growY: 0, scale: 1, labelColor: 'black',
        color: 'black', fill: 'none', size: 'm', font: 'draw', align: 'middle', verticalAlign: 'middle', richText: richText('Box'),
    },
};
export const FRAME = {
    ...base, id: 'shape:frame1', typeName: 'shape', type: 'frame', x: 0, y: 300, index: 'a4',
    props: { w: 320, h: 180, name: 'Plan', color: 'black' },
};
export const ARROW = {
    ...base, id: 'shape:arrow1', typeName: 'shape', type: 'arrow', x: 0, y: 0, index: 'a5',
    props: {
        kind: 'arc', labelColor: 'black', color: 'black', fill: 'none', dash: 'draw', size: 'm', arrowheadStart: 'none',
        arrowheadEnd: 'arrow', font: 'draw', start: { x: 0, y: 0 }, end: { x: 100, y: 0 }, bend: 0, text: 'next',
        labelPosition: 0.5, scale: 1, elbowMidPoint: 0.5,
    },
};
export const DRAW = {
    ...base, id: 'shape:draw1', typeName: 'shape', type: 'draw', x: 50, y: 500, index: 'a6',
    props: {
        color: 'black', fill: 'none', dash: 'draw', size: 'm',
        segments: [{ type: 'free', points: [{ x: 0, y: 0, z: 0.5 }, { x: 10, y: 10, z: 0.5 }] }],
        isComplete: true, isClosed: false, isPen: false, scale: 1,
    },
};
export const LINE = {
    ...base, id: 'shape:line1', typeName: 'shape', type: 'line', x: 300, y: 500, index: 'a7',
    props: {
        color: 'black', dash: 'draw', size: 'm', spline: 'line', scale: 1,
        points: { a1: { id: 'a1', index: 'a1', x: 0, y: 0 }, a2: { id: 'a2', index: 'a2', x: 100, y: 0 } },
    },
};
/** A work item's shape (A30a): the module's own kind, an item's id and a size. */
export const WORK_ITEM = {
    ...base, id: 'shape:item1', typeName: 'shape', type: 'workItem', x: 600, y: 20, index: 'a8',
    props: { workItemId: 'cmitem1', w: 240, h: 96 },
};
export const BINDING_START = {
    id: 'binding:b1', typeName: 'binding', type: 'arrow', fromId: 'shape:arrow1', toId: 'shape:note1',
    props: { terminal: 'start', normalizedAnchor: { x: 0.5, y: 0.5 }, isExact: false, isPrecise: false, snap: 'none' }, meta: {},
};
export const BINDING_END = {
    ...BINDING_START, id: 'binding:b2', toId: 'shape:geo1',
    props: { ...BINDING_START.props, terminal: 'end' },
};

const para = (text: string, marks?: ReadonlyArray<{ type: string }>) => ({
    type: 'paragraph', attrs: { dir: 'auto' }, content: [marks ? { type: 'text', text, marks } : { type: 'text', text }],
});
const item = (text: string, ...nested: ReadonlyArray<Record<string, unknown>>) => ({ type: 'listItem', content: [para(text), ...nested] });
/**
 * Rich text with lists as tldraw 3.15.6's Tiptap 2 writes them (its
 * decision 505): a bullet list holding an ordered list holding a bullet list,
 * the deepest the canvas schema admits (`CANVAS_LIST_DEPTH`, 3).
 */
export const LISTS_RICH_TEXT = {
    type: 'doc',
    content: [
        para('Plan'),
        {
            type: 'bulletList',
            content: [
                item('First', {
                    type: 'orderedList',
                    attrs: { start: 1, type: null },
                    content: [item('One', { type: 'bulletList', content: [item('Deep')] }), { type: 'listItem', content: [para('Two', [{ type: 'bold' }])] }],
                }),
                item('Second'),
            ],
        },
    ],
};
/** The plain text the projection reads from `LISTS_RICH_TEXT`. */
export const LISTS_PLAIN_TEXT = 'Plan\n- First\n  1. One\n    - Deep\n  2. Two\n- Second';
/** A sticky whose text holds lists. */
export const LISTS_NOTE = { ...NOTE, id: 'shape:lists1', x: 800, y: 300, index: 'a9', props: { ...NOTE.props, richText: LISTS_RICH_TEXT } };

export const SHAPES = [TEXT, NOTE, GEO, FRAME, ARROW, DRAW, LINE, WORK_ITEM] as const;
export const ALL_RECORDS = [DOCUMENT, PAGE, ...SHAPES, BINDING_START, BINDING_END] as const;
