/**
 * What an electrical design's drawing asks PDFKit for (Islestone module A34j),
 * shape by shape: the documentation pack is read by people who never open the
 * canvas, so what the canvas shows and the pack leaves out is a fault in it. The
 * PDF as a viewer reads it is `pack-pdf.test.ts`.
 */
import sharp from 'sharp';

import { createPdfDocument } from '@/lib/pdf/pdfKitFactory';
import type { CanvasRecord } from '@/lib/pm/canvas/schema';
import { canvasContentRecords } from '@/lib/pm/canvas/restore';
import { STRING_FILL_COLOURS } from '@/lib/pm/electrical/layout';
import { drawElectricalDrawing, placeDrawingShapes, underlayPixelSizes, type ElectricalDrawingInput } from '@/lib/pm/electrical/pack-drawing';
import { ELECTRICAL_SYMBOL_IDS, LINE_STYLE_META_KEY, SCALE_META_KEY, TITLE_BLOCK_FIELDS } from '@/lib/pm/electrical/spec';

import { ARRAY_LAYOUT, CONDUCTOR, DOCUMENT, FRAME, GEO, IMAGE, IMAGE_ASSET, INVERTER, MV_CONDUCTOR, PAGE, PV_STRING, richText, TEXT, TITLE_BLOCK, WORK_ITEM } from '../../../fixtures/pm-canvas/records';

const AREA = { x: 50, y: 80, width: 495, height: 680 };
const WORDS: ElectricalDrawingInput['words'] = {
    noAccess: 'No access',
    notToScale: 'Not to scale',
    titleBlock: Object.fromEntries(TITLE_BLOCK_FIELDS.map((f) => [f, `${f}:`])) as ElectricalDrawingInput['words']['titleBlock'],
    facing: (tilt, azimuth) => [tilt === undefined ? '' : `tilt ${tilt}`, azimuth === undefined ? '' : `azimuth ${azimuth}`].filter(Boolean).join(', '),
};

type Shape = { id: string; props: object };
/** A fixture shape with some of it changed, its props one by one. */
const like = <T extends Shape>(shape: T, over: Record<string, unknown> = {}, props: Record<string, unknown> = {}) => ({ ...shape, ...over, props: { ...shape.props, ...props } });
/** Records as the store keeps them; one the canvas schema refuses fails the test that wrote it. */
function stored(...records: readonly unknown[]): CanvasRecord[] {
    const all = [DOCUMENT, PAGE, ...records];
    const kept = [...canvasContentRecords(JSON.stringify({ records: all }))!.values()];
    expect(kept).toHaveLength(new Set(all.map((r) => (r as { id: string }).id)).size);
    return kept;
}
/** The document record with what an electrical design keeps on it. */
const documentWith = (meta: Record<string, unknown>) => ({ ...DOCUMENT, meta });

type Call = [name: string, ...args: unknown[]];
const WATCHED = ['image', 'openImage', 'stroke', 'fill', 'fillAndStroke', 'fillColor', 'fillOpacity', 'text', 'dash', 'transform', 'translate', 'scale', 'ellipse', 'rect', 'path'] as const;

/** Draw the records and keep what PDFKit was asked for, in order. */
function draw(records: readonly CanvasRecord[], over: Partial<ElectricalDrawingInput> = {}) {
    const doc = createPdfDocument({ reportTitle: 'T', tenantName: 'W', generatedAt: '2026-12-02T10:00:00.000Z' });
    const calls: Call[] = [];
    // PDFKit's own methods call each other: only what the drawing asks for itself is kept.
    let inside = false;
    const watched = doc as unknown as Record<string, (...args: unknown[]) => unknown>;
    for (const name of WATCHED) {
        const own = watched[name]!.bind(doc);
        watched[name] = (...args) => {
            if (inside) return own(...args);
            calls.push([name, ...args]);
            inside = true;
            try {
                return own(...args);
            } finally {
                inside = false;
            }
        };
    }
    const answer = drawElectricalDrawing(doc, { records, itemRef: () => null, words: WORDS, ...over }, AREA);
    doc.end();
    const of = (...names: string[]) => calls.filter(([name]) => names.includes(name));
    return { answer, calls, of, texts: of('text').map(([, s]) => String(s)), marks: of('stroke', 'fill', 'fillAndStroke').length };
}

describe("a symbol's drawing", () => {
    it.each(ELECTRICAL_SYMBOL_IDS)('draws %s with its designation, on a single-line drawing and on a multi-line one', (symbol) => {
        const shape = { ...PV_STRING, props: { symbol, designation: 'X1' } };
        const single = draw(stored(shape));
        const multi = draw(stored(documentWith({ [LINE_STYLE_META_KEY]: 'multiLine' }), shape));
        expect(single.marks).toBeGreaterThan(0);
        expect(multi.marks).toBeGreaterThan(0);
        expect([single.texts.at(-1), multi.texts.at(-1)]).toEqual(['X1', 'X1']);
    });

    it('writes no designation where there is none yet', () => {
        expect(draw(stored(like(INVERTER, {}, { designation: '', workItemId: undefined }))).texts).toEqual([]);
    });
});

describe("a conductor's drawing", () => {
    it('is dashed by what it carries, along its route, with its designation', () => {
        const dc = draw(stored(CONDUCTOR));
        const earth = draw(stored(like(CONDUCTOR, {}, { system: 'PE' })));
        expect(dc.texts).toEqual(['W1']);
        expect([dc.of('dash').length, earth.of('dash').length]).toEqual([0, 1]);
        expect(dc.of('path')).toEqual([['path', 'M 0 0 L 0 120']]);
        // An orthogonal one turns on its way.
        expect(String(draw(stored(MV_CONDUCTOR)).of('path')[0]![1]).split('L').length).toBeGreaterThan(2);
    });
});

describe("an array layout's drawing", () => {
    const LAYOUT = like(ARRAY_LAYOUT, { x: 0, y: 0 });

    it("names a string's modules by the string and fills them in its colour, the others on paper", () => {
        const { texts, of } = draw(stored(documentWith({ [SCALE_META_KEY]: { unitsPerMetre: 50 } }), PV_STRING, LAYOUT));
        // The symbol's own designation, then one per module of the string.
        expect(texts.filter((s) => s === 'PV1')).toHaveLength(4);
        const fills = of('fillAndStroke').map(([, fill]) => fill);
        expect(fills.filter((f) => f === STRING_FILL_COLOURS[0])).toHaveLength(3);
        expect(fills.filter((f) => f === '#ffffff')).toHaveLength(3);
    });

    it('says which way it faces, and that it is not to scale where the drawing has none', () => {
        const scaled = draw(stored(documentWith({ [SCALE_META_KEY]: { unitsPerMetre: 50 } }), LAYOUT)).texts;
        expect(scaled).toContain('Roof A · tilt 30, azimuth 180');
        expect(scaled).not.toContain('Not to scale');
        expect(draw(stored(LAYOUT)).texts).toContain('Not to scale');
    });

    it('writes only what is known of its facing', () => {
        expect(draw(stored(like(LAYOUT, {}, { tiltDeg: undefined, azimuthDeg: undefined }))).texts).toContain('Roof A');
        expect(draw(stored(like(LAYOUT, {}, { designation: '', azimuthDeg: undefined }))).texts).toContain('tilt 30');
    });

    it('names no module where the string is gone from the drawing or the module is too small to hold a name', () => {
        const small = like(LAYOUT, {}, { w: 16.7, h: 17.1 });
        expect(draw(stored(PV_STRING, small)).texts.filter((s) => s === 'PV1')).toHaveLength(1);
        expect(draw(stored(LAYOUT)).texts).not.toContain('PV1');
    });
});

describe('the other shapes', () => {
    it("fills the title block's five rows, a long value cut and an empty one left empty", () => {
        const { texts } = draw(stored(like(TITLE_BLOCK, {}, { site: 'S'.repeat(60), date: '' })));
        expect(texts).toEqual(['project:', 'House roof', 'site:', `${'S'.repeat(39)}…`, 'designer:', 'Ana', 'revision:', 'B', 'date:']);
    });

    it('draws a text shape line by line, its size and scale as on the canvas', () => {
        const words = { type: 'doc', content: ['North roof', 'South roof'].flatMap((t) => richText(t).content) };
        const small = draw(stored(like(TEXT, {}, { richText: words, size: 's' })));
        const large = draw(stored(like(TEXT, {}, { richText: words, size: 'xl', scale: 2 })));
        expect([small.texts, large.texts]).toEqual([['North roof', 'South roof'], ['North roof', 'South roof']]);
        // 18 and 88 units a line, 1.35 of it apart.
        const apart = ({ of }: typeof small) => Number(of('text')[1]![3]) - Number(of('text')[0]![3]);
        expect([apart(small), apart(large)]).toEqual([expect.closeTo(18 * 1.35), expect.closeTo(88 * 1.35)]);
    });

    it("shows a work item's key and title to who may read it, a long title cut, and to nobody else", () => {
        const records = stored(WORK_ITEM);
        expect(draw(records, { itemRef: (id) => ({ key: 'WEB-7', title: `${id} ${'t'.repeat(60)}` }) }).texts).toEqual(['WEB-7', `cmitem1 ${'t'.repeat(31)}…`]);
        expect(draw(records).texts).toEqual(['No access']);
    });

    it('outlines a frame under its name', () => {
        const { texts, of } = draw(stored(FRAME));
        expect(texts).toEqual(['Plan']);
        expect(of('rect')).toContainEqual(['rect', 0, 0, 320, 180]);
    });

    it('leaves out a whiteboard shape an electrical design has no drawing for, which takes no room', () => {
        const { answer, marks } = draw(stored(GEO));
        expect([answer, marks]).toEqual([null, 0]);
    });
});

describe("the shapes' places", () => {
    const at = (records: readonly CanvasRecord[], id: string) => placeDrawingShapes(records).find((p) => p.shape.id === id)!.matrix;

    it("puts a frame's shape in the frame's own space, turned with it", () => {
        const child = like(PV_STRING, { parentId: FRAME.id, x: 10, y: 20 });
        expect(at(stored(FRAME, child), child.id)).toEqual([1, 0, 0, 1, 10, 320]);
        const turned = at(stored({ ...FRAME, rotation: Math.PI / 2 }, child), child.id);
        // A quarter turn carries (10, 20) to (-20, 10).
        expect(turned).toEqual([0, 1, -1, 0, -20, 310].map((n) => expect.closeTo(n)));
    });

    it('draws siblings by their index, a parent before what it holds, and a shape whose parent is gone on the page', () => {
        const child = like(PV_STRING, { parentId: FRAME.id, index: 'a1' });
        const orphan = like(TITLE_BLOCK, { parentId: 'shape:gone', index: 'a2' });
        const twins = [like(INVERTER, { id: 'shape:b', index: 'aZ' }), like(INVERTER, { id: 'shape:a', index: 'aZ' })];
        expect(placeDrawingShapes(stored(...twins, child, FRAME, orphan)).map((p) => p.shape.id)).toEqual([orphan.id, FRAME.id, child.id, 'shape:a', 'shape:b']);
    });

    it('scales a drawing down to its space and never up, and gives the height it took', () => {
        const small = draw(stored(FRAME)).answer!;
        const wide = draw(stored(like(FRAME, {}, { w: 4950, h: 1000 }))).answer!;
        expect(small).toEqual({ scale: 1, height: 198 });
        expect(wide.scale).toBeCloseTo(0.1);
        expect(wide.height).toBeCloseTo(101.8);
    });
});

describe("an underlay's drawing", () => {
    let data: Buffer;
    beforeAll(async () => {
        data = await sharp({ create: { width: 64, height: 40, channels: 3, background: '#c82828' } }).jpeg().toBuffer();
    });
    const drawnWith = (records: readonly CanvasRecord[], ...ids: string[]) => draw(records, { underlays: new Map(ids.map((id) => [id, { attachmentId: 'att_1', data }])) });
    /** The transforms after the shape's own place. */
    const flips = (calls: Call[]) => calls.filter(([name]) => name === 'transform').slice(1).map(([, ...m]) => m);

    it('lies behind everything else, whatever its order on the canvas', () => {
        const { calls } = drawnWith(stored(INVERTER, IMAGE_ASSET, { ...IMAGE, index: 'aZ' }), IMAGE.id);
        const first = (name: string) => calls.findIndex(([n]) => n === name);
        expect(first('image')).toBeGreaterThan(-1);
        expect(first('image')).toBeLessThan(first('text'));
    });

    it('embeds one picture however many shapes draw it', () => {
        const { of } = drawnWith(stored(IMAGE_ASSET, IMAGE, like(IMAGE, { id: 'shape:image2', x: 0 })), IMAGE.id, 'shape:image2');
        expect([of('openImage').length, of('image').length]).toEqual([1, 2]);
    });

    it('fills its shape with the crop of the picture', () => {
        const half = { topLeft: { x: 0.5, y: 0.25 }, bottomRight: { x: 1, y: 0.75 } };
        const { of } = drawnWith(stored(IMAGE_ASSET, like(IMAGE, {}, { crop: half })), IMAGE.id);
        // Half the picture in a 320 by 240 shape: the whole one is twice that, moved so its cropped corner meets the shape's.
        expect(of('image')[0]!.slice(2)).toEqual([-320, -120, { width: 640, height: 480 }]);
    });

    it('is cut round, flipped and faded as on the canvas', () => {
        const plain = drawnWith(stored(IMAGE_ASSET, IMAGE), IMAGE.id);
        expect([plain.of('ellipse'), flips(plain.calls), plain.of('fillOpacity')]).toEqual([[], [], []]);
        const round = { topLeft: { x: 0, y: 0 }, bottomRight: { x: 1, y: 1 }, isCircle: true };
        const changed = drawnWith(stored(IMAGE_ASSET, like(IMAGE, { opacity: 0.4 }, { crop: round, flipX: true, flipY: true })), IMAGE.id);
        expect(changed.of('ellipse')).toEqual([['ellipse', 160, 120, 160, 120]]);
        expect(flips(changed.calls)).toEqual([
            [-1, 0, 0, 1, 320, 0],
            [1, 0, 0, -1, 0, 240],
        ]);
        expect(changed.of('fillOpacity')).toEqual([['fillOpacity', 0.4]]);
    });

    it('needs as many pixels as print sharp, more of a picture that is cropped', () => {
        const pixels = (crop: unknown) =>
            underlayPixelSizes(stored(IMAGE_ASSET, like(IMAGE, {}, { crop })), new Set([IMAGE.id]), { width: 10_000, height: 10_000 }, { dpi: 144, maxEdge: 5000 }).get(IMAGE.id);
        expect(pixels(null)).toEqual({ width: 640, height: 480 });
        expect(pixels({ topLeft: { x: 0.5, y: 0.25 }, bottomRight: { x: 1, y: 0.75 } })).toEqual({ width: 1280, height: 960 });
        expect(underlayPixelSizes(stored(), new Set(), AREA, { dpi: 144, maxEdge: 5000 }).size).toBe(0);
    });
});
