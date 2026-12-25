/**
 * The drawing of an electrical design's pack, shape by shape: what each kind of
 * shape writes and where, beyond what `pack-pdf.test.ts` reads back from the
 * finished PDF.
 *
 *   - every symbol of the spec is drawn, with its designation;
 *   - a text shape's lines, a frame's name, a work item's key and title as the
 *     person who asked may read them, an array layout's strings and facing;
 *   - an underlay's crop, flips and opacity, one picture opened per attachment;
 *   - a child placed in its parent's space, siblings in their order.
 */
import sharp from 'sharp';

import { createPdfDocument } from '@/lib/pdf/pdfKitFactory';
import type { CanvasRecord } from '@/lib/pm/canvas/schema';
import { drawElectricalDrawing, placeDrawingShapes, underlayPixelSizes, type DrawingUnderlayImage, type ElectricalDrawingInput } from '@/lib/pm/electrical/pack-drawing';
import { defaultElectricalProps, ELECTRICAL_SYMBOL_IDS, TITLE_BLOCK_FIELDS } from '@/lib/pm/electrical/spec';

import { ARRAY_LAYOUT, CONDUCTOR, DOCUMENT, FRAME, GEO, IMAGE, INVERTER, PAGE, PV_STRING, richText, TEXT, TITLE_BLOCK, WORK_ITEM } from '../../../fixtures/pm-canvas/records';

const AREA = { x: 50, y: 80, width: 495, height: 680 };
const ROOMY = { x: 0, y: 0, width: 100_000, height: 100_000 };

const records = (...list: readonly unknown[]): CanvasRecord[] => [DOCUMENT, PAGE, ...list] as unknown as CanvasRecord[];

const FOLLOWED = ['image', 'text', 'rect', 'ellipse', 'transform', 'fillOpacity', 'openImage', 'fontSize'] as const;
type Call = { name: (typeof FOLLOWED)[number]; args: unknown[] };

const WORDS: ElectricalDrawingInput['words'] = {
    noAccess: 'No access',
    notToScale: 'Not to scale',
    titleBlock: Object.fromEntries(TITLE_BLOCK_FIELDS.map((f) => [f, `[${f}]`])) as ElectricalDrawingInput['words']['titleBlock'],
    facing: (tilt, azimuth) => [tilt === undefined ? '' : `tilt ${tilt}`, azimuth === undefined ? '' : `azimuth ${azimuth}`].filter(Boolean).join(', '),
};

/** Draw, and list what PDFKit was asked for. */
function draw(input: Partial<ElectricalDrawingInput> & Pick<ElectricalDrawingInput, 'records'>, area = AREA) {
    const doc = createPdfDocument({ reportTitle: 'T', tenantName: 'W', generatedAt: '2026-12-02T10:00:00.000Z' });
    const calls: Call[] = [];
    const methods = doc as unknown as Record<string, (...args: unknown[]) => unknown>;
    for (const name of FOLLOWED) {
        const own = methods[name]!.bind(doc);
        methods[name] = (...args: unknown[]) => {
            calls.push({ name, args });
            return own(...args);
        };
    }
    const answer = drawElectricalDrawing(doc, { itemRef: () => null, words: WORDS, ...input }, area);
    doc.end();
    const of = (name: Call['name']) => calls.filter((c) => c.name === name).map((c) => c.args);
    return { answer, of, texts: of('text').map((a) => String(a[0])) };
}

let picture: Buffer;
beforeAll(async () => {
    picture = await sharp({ create: { width: 64, height: 40, channels: 3, background: '#c82828' } }).jpeg().toBuffer();
});

const imageShape = (over: Record<string, unknown> = {}, props: Record<string, unknown> = {}) => ({ ...IMAGE, x: 0, y: 0, ...over, props: { ...IMAGE.props, ...props } });
const underlaysOf = (...ids: string[]): Map<string, DrawingUnderlayImage> => new Map(ids.map((id) => [id, { attachmentId: 'att-roof', data: picture }]));

describe('the symbols', () => {
    it.each(ELECTRICAL_SYMBOL_IDS)('draws %s under its designation', (symbol) => {
        const shape = { ...INVERTER, props: { ...defaultElectricalProps(symbol), designation: 'X9' } };
        const { answer, texts } = draw({ records: records(shape) }, ROOMY);
        expect(answer).toMatchObject({ scale: 1 });
        expect(texts).toContain('X9');
        // No linked item: no key and no "No access".
        expect(texts).not.toContain('No access');
    });

    it('names a conductor beside its middle, and writes nothing for one with no designation', () => {
        expect(draw({ records: records(CONDUCTOR) }).texts).toEqual(['W1']);
        expect(draw({ records: records({ ...CONDUCTOR, props: { ...CONDUCTOR.props, designation: '' } }) }).texts).toEqual([]);
    });
});

describe('the plain shapes', () => {
    it("writes a text shape line by line, at its size times its scale, a long line cut", () => {
        const long = 'x'.repeat(300);
        const lines = { type: 'doc', content: [...richText('First').content, ...richText(long).content] };
        const { texts, of } = draw({ records: records({ ...TEXT, props: { ...TEXT.props, size: 'l', scale: 2, richText: lines } }) });
        expect(texts).toEqual(['First', `${'x'.repeat(199)}…`]);
        expect(of('fontSize').slice(0, 2)).toEqual([[72], [72]]);
    });

    it('takes no more room for a text of a size it does not know than for a medium one, and draws none it cannot read', () => {
        const at = (props: Record<string, unknown>) => draw({ records: records({ ...TEXT, props: { ...TEXT.props, ...props } }) }, ROOMY);
        expect(at({ size: 'huge' }).answer).toEqual(at({ size: 'm' }).answer);
        expect(at({ richText: null }).texts).toEqual([]);
    });

    it('names a frame, and a work item only to who may read it, its title cut', () => {
        const title = 'Mount the inverter on the north wall of the plant room';
        const readable = draw({ records: records(FRAME, WORK_ITEM), itemRef: (id) => (id === WORK_ITEM.props.workItemId ? { key: 'WEB-7', title } : null) });
        expect(readable.texts).toEqual(['Plan', 'WEB-7', `${title.slice(0, 39)}…`]);
        expect(draw({ records: records(FRAME, WORK_ITEM) }).texts).toEqual(['Plan', 'No access']);
    });

    it("writes each of the title block's fields beside its label", () => {
        const { texts } = draw({ records: records(TITLE_BLOCK) });
        const values: Record<string, unknown> = TITLE_BLOCK.props;
        for (const field of TITLE_BLOCK_FIELDS) {
            expect(texts).toContain(`[${field}]`);
            if (values[field]) expect(texts[texts.indexOf(`[${field}]`) + 1]).toBe(values[field]);
        }
    });

    it('draws no shape the pack has no drawing for, and answers null when that is all there is', () => {
        expect(draw({ records: records(GEO) }).answer).toBeNull();
        expect(draw({ records: records(GEO, FRAME) }).texts).toEqual(['Plan']);
    });
});

describe('an array layout', () => {
    it("names each module's string and the layout's facing, and says when it is not to scale", () => {
        const { texts } = draw({ records: records(PV_STRING, ARRAY_LAYOUT) });
        // The string's own designation, then on the three modules in it; the second row's three belong to none.
        expect(texts.filter((t) => t === 'PV1')).toHaveLength(4);
        expect(texts).toContain('Roof A · tilt 30, azimuth 180');
        expect(texts).toContain('Not to scale');
    });

    it('is to scale once the drawing has a scale', () => {
        const scaled = [{ ...DOCUMENT, meta: { scale: { unitsPerMetre: 50 } } }, PAGE, PV_STRING, ARRAY_LAYOUT] as unknown as CanvasRecord[];
        expect(draw({ records: scaled }).texts).not.toContain('Not to scale');
    });

    it('writes no name for a string that is not in the drawing, nor on modules too small to read one', () => {
        expect(draw({ records: records(ARRAY_LAYOUT) }).texts).not.toContain('PV1');
        const tiny = { ...ARRAY_LAYOUT, props: { ...ARRAY_LAYOUT.props, w: 12, h: 12 } };
        expect(draw({ records: records(PV_STRING, tiny) }).texts.filter((t) => t === 'PV1')).toHaveLength(1);
    });

    it('is headed by its designation alone when it faces nowhere stated', () => {
        const { tiltDeg: _tilt, azimuthDeg: _azimuth, ...props } = ARRAY_LAYOUT.props;
        expect(draw({ records: records({ ...ARRAY_LAYOUT, props }) }).texts).toContain('Roof A');
    });
});

describe('an underlay', () => {
    it('fills its shape with its crop of the picture', () => {
        const cropped = imageShape({}, { crop: { topLeft: { x: 0.25, y: 0.5 }, bottomRight: { x: 0.75, y: 1 } } });
        const { of } = draw({ records: records(cropped), underlays: underlaysOf(IMAGE.id) });
        // Half the picture each way fills 320 × 240, so the whole is 640 × 480, moved back by the crop's corner.
        expect(of('image')).toEqual([[expect.anything(), -160, -240, { width: 640, height: 480 }]]);
    });

    it('is clipped to an ellipse for a round crop, and to its box otherwise', () => {
        const whole = { topLeft: { x: 0, y: 0 }, bottomRight: { x: 1, y: 1 } };
        const round = draw({ records: records(imageShape({}, { crop: { ...whole, isCircle: true } })), underlays: underlaysOf(IMAGE.id) });
        expect(round.of('ellipse')).toEqual([[160, 120, 160, 120]]);
        const square = draw({ records: records(imageShape()), underlays: underlaysOf(IMAGE.id) });
        expect(square.of('ellipse')).toEqual([]);
        expect(square.of('rect')).toContainEqual([0, 0, 320, 240]);
    });

    it('is mirrored about its own box, and faded only below full opacity', () => {
        const flipped = draw({ records: records(imageShape({ opacity: 0.4 }, { flipX: true, flipY: true })), underlays: underlaysOf(IMAGE.id) });
        expect(flipped.of('transform')).toEqual(expect.arrayContaining([[-1, 0, 0, 1, 320, 0], [1, 0, 0, -1, 0, 240]]));
        expect(flipped.of('fillOpacity')).toContainEqual([0.4]);
        const plain = draw({ records: records(imageShape()), underlays: underlaysOf(IMAGE.id) });
        expect(plain.of('fillOpacity').filter(([opacity]) => typeof opacity === 'number')).toEqual([]);
        expect(plain.of('transform')).not.toContainEqual([-1, 0, 0, 1, 320, 0]);
    });

    it('is opened once however many shapes draw its attachment', () => {
        const twice = draw({ records: records(imageShape(), imageShape({ id: 'shape:image2', x: 400 })), underlays: underlaysOf(IMAGE.id, 'shape:image2') });
        expect(twice.of('openImage').filter(([data]) => data === picture)).toHaveLength(1);
        expect(twice.of('image')).toHaveLength(2);
    });

    it('is not drawn at no size or with an empty crop', () => {
        const nothing = { topLeft: { x: 0.5, y: 0 }, bottomRight: { x: 0.5, y: 1 } };
        for (const props of [{ w: 0 }, { h: 0 }, { crop: nothing }]) {
            expect(draw({ records: records(FRAME, imageShape({}, props)), underlays: underlaysOf(IMAGE.id) }).of('image')).toEqual([]);
        }
    });

    it("is re-encoded large enough for the whole picture its crop is cut from", () => {
        const cropped = imageShape({}, { crop: { topLeft: { x: 0, y: 0 }, bottomRight: { x: 0.5, y: 0.25 } } });
        const named = new Set([IMAGE.id]);
        const at = { dpi: 72, maxEdge: 5_000 };
        expect(underlayPixelSizes(records(cropped, FRAME), named, ROOMY, at)).toEqual(new Map([[IMAGE.id, { width: 640, height: 960 }]]));
        // An empty crop is sized as the shape itself, never by a division by zero.
        const empty = imageShape({}, { crop: { topLeft: { x: 1, y: 1 }, bottomRight: { x: 1, y: 1 } } });
        expect(underlayPixelSizes(records(empty), named, ROOMY, at).get(IMAGE.id)).toEqual({ width: 320, height: 240 });
        expect(underlayPixelSizes(records(), named, ROOMY, at).size).toBe(0);
    });
});

describe('where a shape stands', () => {
    it("places a child in its parent's turned space, after its parent", () => {
        const parent = { ...FRAME, x: 100, y: 50, rotation: Math.PI / 2, index: 'a9' };
        const child = { ...TEXT, x: 10, y: 0, parentId: FRAME.id, index: 'a1' };
        const placed = placeDrawingShapes(records(child, parent));
        expect(placed.map((p) => p.shape.id)).toEqual([FRAME.id, TEXT.id]);
        const [, , , , x, y] = placed[1]!.matrix;
        expect(x).toBeCloseTo(100);
        expect(y).toBeCloseTo(60);
    });

    it('orders siblings by index, then by id, and puts one whose parent is gone on the page', () => {
        const at = (id: string, index: string, parentId = PAGE.id) => ({ ...TEXT, id: `shape:${id}`, index, parentId });
        const placed = placeDrawingShapes(records(at('d', 'a3', 'shape:gone'), at('c', 'a2'), at('b', 'a2'), at('a', 'a1'), at('e', 'a2')));
        expect(placed.map((p) => p.shape.id)).toEqual(['shape:a', 'shape:b', 'shape:c', 'shape:e', 'shape:d']);
    });

    it('is scaled down to fit and never up, and reports the height it took', () => {
        const wide = { ...FRAME, props: { ...FRAME.props, w: 990, h: 180 } };
        const { answer } = draw({ records: records(wide) });
        expect(answer!.scale).toBe(0.5);
        // The frame's 180 and the 18 above it for its name, halved.
        expect(answer!.height).toBeCloseTo(99);
    });
});
