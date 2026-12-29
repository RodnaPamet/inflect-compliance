/**
 * Canvas records as tldraw 3.15.6 writes them, one per shape kind, a binding,
 * the document and the page (Islestone module A29a, A30a, A34d; Islestone's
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
/** An image (A32h): tldraw's own shape, its asset naming the canvas's embedded file in the document's form. */
export const IMAGE_ASSET = {
    id: 'asset:one', typeName: 'asset', type: 'image', meta: {},
    props: { w: 640, h: 480, name: '', isAnimated: false, mimeType: 'image/png', src: 'islestone-file:att_1', fileSize: 2048 },
};
export const IMAGE = {
    ...base, id: 'shape:image1', typeName: 'shape', type: 'image', x: 900, y: 20, index: 'a9',
    props: { w: 320, h: 240, playing: true, url: '', assetId: IMAGE_ASSET.id, crop: null, flipX: false, flipY: false, altText: 'A pump' },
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

export const SHAPES = [TEXT, NOTE, GEO, FRAME, ARROW, DRAW, LINE, WORK_ITEM, IMAGE] as const;
export const ALL_RECORDS = [DOCUMENT, PAGE, IMAGE_ASSET, ...SHAPES, BINDING_START, BINDING_END] as const;

/**
 * An electrical design (A34d): a PV string over an inverter, a
 * conductor from the string's `dc` terminal to the inverter's `mppt-1`, both
 * ends bound. The string's terminal is at (50, -120), the inverter's at (50, 0).
 */
export const PV_STRING = {
    ...base, id: 'shape:pv1', typeName: 'shape', type: 'islestone-electrical', x: 0, y: -200, index: 'aB',
    props: { symbol: 'pv-string', designation: 'PV1', modulesInSeries: 12, vocV: 49.5, manufacturer: 'Example' },
};
export const INVERTER = {
    ...base, id: 'shape:inv1', typeName: 'shape', type: 'islestone-electrical', x: 0, y: 0, index: 'aC',
    props: { symbol: 'inverter', designation: 'INV1', mpptInputs: 1, acConnection: 'AC1', ratedAcPowerKw: 5, workItemId: 'cmitem2' },
};
export const CONDUCTOR = {
    ...base, id: 'shape:w1', typeName: 'shape', type: 'islestone-conductor', x: 50, y: -120, index: 'aD',
    props: { start: { x: 0, y: 0 }, end: { x: 0, y: 120 }, route: 'straight', system: 'DC', designation: 'W1', crossSectionMm2: '6', material: 'Cu', lengthM: 18 },
};
export const TERMINAL_START = {
    id: 'binding:t1', typeName: 'binding', type: 'islestone-terminal', fromId: 'shape:w1', toId: 'shape:pv1', props: { end: 'start', terminalId: 'dc' }, meta: {},
};
export const TERMINAL_END = {
    id: 'binding:t2', typeName: 'binding', type: 'islestone-terminal', fromId: 'shape:w1', toId: 'shape:inv1', props: { end: 'end', terminalId: 'mppt-1' }, meta: {},
};
/** A title block (A34d): five texts, the date a calendar day or empty; its size is fixed. */
export const TITLE_BLOCK = {
    ...base, id: 'shape:tb1', typeName: 'shape', type: 'islestone-title-block', x: 400, y: 200, index: 'aE',
    props: { project: 'House roof', site: 'Sofia', designer: 'Ana', revision: 'B', date: '2026-03-01' },
};
/**
 * An array layout (A34d): two rows of three portrait modules, the
 * first row's three in the PV string above (`strings[0]`), the second row's
 * none; 1,700 × 1,100 mm modules with 20 mm gaps drawn at 50 units per metre,
 * copied from an entry of the equipment library (#6913).
 */
export const ARRAY_LAYOUT = {
    ...base, id: 'shape:al1', typeName: 'shape', type: 'islestone-array-layout', x: -400, y: -400, index: 'aF',
    props: {
        designation: 'Roof A', rows: 2, columns: 3, orientation: 'portrait', strings: ['shape:pv1'], cells: [1, 1, 1, 0, 0, 0],
        w: 167, h: 171, moduleWidthMm: 1100, moduleHeightMm: 1700, columnGapMm: 20, rowGapMm: 20, tiltDeg: 30, azimuthDeg: 180, manufacturer: 'Example', model: 'M400', equipmentId: 'cmmodule1',
    },
};
/**
 * The utility scale (A34d): an MV transformer whose `mv`
 * terminal is joined by an MV conductor to a ring main unit's first
 * transformer feeder, both ends bound. The transformer's `mv` terminal is at
 * (840, 120), the ring main unit's `feeder-1` at (860, 280).
 */
export const MV_TRANSFORMER = {
    ...base, id: 'shape:tr1', typeName: 'shape', type: 'islestone-electrical', x: 800, y: 0, index: 'aG',
    props: { symbol: 'mv-transformer', designation: 'T1', ratedPowerKva: 2500, lvWindingVoltageV: 800, mvWindingVoltageKv: 20, vectorGroup: 'Dyn11', impedancePct: 6, transformerInsulation: 'liquid' },
};
export const RING_MAIN_UNIT = {
    ...base, id: 'shape:rmu1', typeName: 'shape', type: 'islestone-electrical', x: 800, y: 200, index: 'aH',
    props: { symbol: 'ring-main-unit', designation: 'Q1', ratedVoltageKv: 24, ratedCurrentA: 630, ringSwitches: 2, transformerFeeders: 1, feederProtection: 'breaker', switchgearInsulation: 'gas' },
};
export const MV_CONDUCTOR = {
    ...base, id: 'shape:w2', typeName: 'shape', type: 'islestone-conductor', x: 840, y: 120, index: 'aI',
    props: { start: { x: 0, y: 0 }, end: { x: 20, y: 160 }, route: 'orthogonal', system: 'MV', designation: 'W2', crossSectionMm2: '95', material: 'Al', lengthM: 40 },
};
export const TERMINAL_MV_START = {
    id: 'binding:t3', typeName: 'binding', type: 'islestone-terminal', fromId: 'shape:w2', toId: 'shape:tr1', props: { end: 'start', terminalId: 'mv' }, meta: {},
};
export const TERMINAL_MV_END = {
    id: 'binding:t4', typeName: 'binding', type: 'islestone-terminal', fromId: 'shape:w2', toId: 'shape:rmu1', props: { end: 'end', terminalId: 'feeder-1' }, meta: {},
};
export const ELECTRICAL_SHAPES = [PV_STRING, INVERTER, CONDUCTOR, TITLE_BLOCK, ARRAY_LAYOUT, MV_TRANSFORMER, RING_MAIN_UNIT, MV_CONDUCTOR] as const;
/** Every shape kind the schema knows: the whiteboard's and the electrical design's. */
export const EVERY_SHAPE = [...SHAPES, ...ELECTRICAL_SHAPES] as const;
/** An electrical design canvas's records: the document, the page, the drawing and its bindings. */
export const ELECTRICAL_RECORDS = [DOCUMENT, PAGE, TEXT, FRAME, WORK_ITEM, ...ELECTRICAL_SHAPES, TERMINAL_START, TERMINAL_END, TERMINAL_MV_START, TERMINAL_MV_END] as const;

/**
 * A multi-line drawing (A34d): its document record's line style
 * `multiLine`, and the PV string's `+` and `−` cores joined by two DC
 * conductors to the inverter's first MPPT input's, every end bound to a core
 * (`dc.plus`, `mppt-1.plus`, …). The cores sit 3 canvas units either side
 * of the single-line terminal: `dc.plus` at (47, -120), `mppt-1.plus` at
 * (47, 0).
 */
export const MULTI_LINE_DOCUMENT = { ...DOCUMENT, meta: { lineStyle: 'multiLine' } };
export const CONDUCTOR_PLUS = {
    ...base, id: 'shape:wp', typeName: 'shape', type: 'islestone-conductor', x: 47, y: -120, index: 'aJ',
    props: { start: { x: 0, y: 0 }, end: { x: 0, y: 120 }, route: 'straight', system: 'DC', designation: 'W1+', crossSectionMm2: '6', material: 'Cu', lengthM: 18 },
};
export const CONDUCTOR_MINUS = {
    ...base, id: 'shape:wm', typeName: 'shape', type: 'islestone-conductor', x: 53, y: -120, index: 'aK',
    props: { start: { x: 0, y: 0 }, end: { x: 0, y: 120 }, route: 'straight', system: 'DC', designation: 'W1-', crossSectionMm2: '6', material: 'Cu', lengthM: 18 },
};
export const TERMINAL_PLUS_START = {
    id: 'binding:tp1', typeName: 'binding', type: 'islestone-terminal', fromId: 'shape:wp', toId: 'shape:pv1', props: { end: 'start', terminalId: 'dc.plus' }, meta: {},
};
export const TERMINAL_PLUS_END = {
    id: 'binding:tp2', typeName: 'binding', type: 'islestone-terminal', fromId: 'shape:wp', toId: 'shape:inv1', props: { end: 'end', terminalId: 'mppt-1.plus' }, meta: {},
};
export const TERMINAL_MINUS_START = {
    id: 'binding:tm1', typeName: 'binding', type: 'islestone-terminal', fromId: 'shape:wm', toId: 'shape:pv1', props: { end: 'start', terminalId: 'dc.minus' }, meta: {},
};
export const TERMINAL_MINUS_END = {
    id: 'binding:tm2', typeName: 'binding', type: 'islestone-terminal', fromId: 'shape:wm', toId: 'shape:inv1', props: { end: 'end', terminalId: 'mppt-1.minus' }, meta: {},
};
/** A multi-line electrical design canvas's records (A34d). */
export const MULTI_LINE_RECORDS = [
    MULTI_LINE_DOCUMENT, PAGE, PV_STRING, INVERTER, CONDUCTOR_PLUS, CONDUCTOR_MINUS,
    TERMINAL_PLUS_START, TERMINAL_PLUS_END, TERMINAL_MINUS_START, TERMINAL_MINUS_END,
] as const;
