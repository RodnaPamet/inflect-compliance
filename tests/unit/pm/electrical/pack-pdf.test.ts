/**
 * An electrical design's documentation pack as a PDF (Islestone module A34j;
 * Islestone's `tests/unit/electrical/pack-pdf.test.ts`, sub-phase 4.6g, same
 * licensor; its owner decisions 408, 417 and 593), read back as a viewer reads it:
 *
 *   - the drawing on a page of its own from the stored records, its symbols'
 *     designations and their linked items' keys as the person who asked may read
 *     them, "No access" otherwise, its underlay an image behind everything else;
 *   - the tables with the commissioning columns, the equipment, the files with their
 *     hashes, the underlay not drawn named, and what the pack does not hold;
 *   - stored text drawn inert, with no link and no script, in English and Bulgarian.
 */
import sharp from 'sharp';

import { createPdfDocument } from '@/lib/pdf/pdfKitFactory';
import { reportWording } from '@/lib/pdf/wording';
import { canvasContentRecords } from '@/lib/pm/canvas/restore';
import type { CanvasRecord } from '@/lib/pm/canvas/schema';
import { electricalPackOf } from '@/lib/pm/electrical/pack';
import { drawElectricalDrawing, underlayPixelSizes, type ElectricalDrawingInput } from '@/lib/pm/electrical/pack-drawing';
import { packPdfWords, renderElectricalPackPdf, type ElectricalPackPdfInput } from '@/lib/pm/electrical/pack-pdf';
import { TITLE_BLOCK_FIELDS } from '@/lib/pm/electrical/spec';

import { DOCUMENT, ELECTRICAL_RECORDS, IMAGE, IMAGE_ASSET, MULTI_LINE_RECORDS, PAGE } from '../../../fixtures/pm-canvas/records';
import { readPdf } from '../../../helpers/read-pdf';

const PLANTED = 'Покрив <script>alert(1)</script> [x](javascript:alert(1))\u0000\u202Eevil\u202C';
const HASH = 'c'.repeat(64);
const AREA = { x: 50, y: 80, width: 495, height: 680 };

/** The fixture's records as the store path keeps them: each parsed by the canvas schema. */
const stored = (records: readonly unknown[]): CanvasRecord[] => [...(canvasContentRecords(JSON.stringify({ records }))?.values() ?? [])];
const RECORDS = stored([...ELECTRICAL_RECORDS, IMAGE_ASSET, IMAGE]);
const UNDERLAY = { shapeId: IMAGE.id, attachmentId: 'att-roof' };

let picture: Buffer;
beforeAll(async () => {
    picture = await sharp({ create: { width: 64, height: 40, channels: 3, background: '#c82828' } }).jpeg().toBuffer();
});

async function render(locale: 'en' | 'bg', over: Partial<ElectricalPackPdfInput> = {}) {
    const bytes = await renderElectricalPackPdf({
        workspaceName: 'Акме <b>ООД</b>',
        pageTitle: PLANTED,
        savedAt: new Date('2026-12-01T07:00:00.000Z'),
        generatedAt: new Date('2026-12-02T10:00:00.000Z'),
        contentHash: HASH,
        pack: electricalPackOf(RECORDS),
        records: RECORDS,
        items: new Map(),
        datasheets: [{ name: 'Inverter <i>datasheet</i>.pdf', bytes: 2048, sha256: 'e'.repeat(64), state: 'available' }],
        underlays: [
            { ...UNDERLAY, name: 'roof.png', sha256: 'f'.repeat(64), state: 'drawn' },
            { shapeId: 'shape:u2', attachmentId: 'att-survey', name: 'survey.png', sha256: null, state: 'held' },
        ],
        underlayImages: new Map([[UNDERLAY.shapeId, { attachmentId: UNDERLAY.attachmentId, data: picture }]]),
        wording: await reportWording(locale),
        words: await packPdfWords(locale),
        ...over,
    });
    const pages: string[] = [];
    // The parser's own page hook, which the repository's type of it leaves out: the text page by page.
    const eachPage = {
        pagerender: async (page: { getTextContent: () => Promise<{ items: Array<{ str: string }> }> }) => {
            const text = (await page.getTextContent()).items.map((i) => i.str).join(' ').replace(/\s+/g, ' ');
            pages.push(text);
            return text;
        },
    };
    await readPdf(bytes, { max: 0, ...eachPage });
    return { raw: bytes.toString('latin1'), pages, text: pages.join('\n') };
}

/** What a drawing asks PDFKit for, in order. */
function drawn(input: Partial<ElectricalDrawingInput> & Pick<ElectricalDrawingInput, 'records'>): { calls: string[]; texts: string[]; answer: ReturnType<typeof drawElectricalDrawing> } {
    const doc = createPdfDocument({ reportTitle: 'T', tenantName: 'W', generatedAt: '2026-12-02T10:00:00.000Z' });
    const calls: string[] = [];
    const texts: string[] = [];
    for (const name of ['image', 'stroke', 'fill', 'fillAndStroke', 'text'] as const) {
        const own = doc[name].bind(doc) as (...args: unknown[]) => unknown;
        Object.assign(doc, {
            [name]: (...args: unknown[]) => {
                calls.push(name);
                if (name === 'text') texts.push(String(args[0]));
                return own(...args);
            },
        });
    }
    const words = { noAccess: 'No access', notToScale: 'Not to scale', titleBlock: Object.fromEntries(TITLE_BLOCK_FIELDS.map((f) => [f, f])) as ElectricalDrawingInput['words']['titleBlock'], facing: () => '' };
    const answer = drawElectricalDrawing(doc, { itemRef: () => null, words, ...input }, AREA);
    doc.end();
    return { calls, texts, answer };
}

describe('the drawing', () => {
    it('draws its underlay first and once, and leaves out an image it is given no bytes for', () => {
        const { calls } = drawn({ records: RECORDS, underlays: new Map([[UNDERLAY.shapeId, { attachmentId: UNDERLAY.attachmentId, data: picture }]]) });
        expect([calls[0], calls.filter((c) => c === 'image').length]).toEqual(['image', 1]);
        expect(drawn({ records: RECORDS }).calls).not.toContain('image');
    });

    it('names a linked work item only to who may read it', () => {
        const linked = stored(ELECTRICAL_RECORDS).map((r): CanvasRecord => (r.typeName === 'shape' && r.type === 'islestone-electrical' ? ({ ...r, props: { ...r.props, workItemId: 'wi-1' } } as CanvasRecord) : r));
        const read = drawn({ records: linked, itemRef: () => ({ key: 'WEB-7', title: 'Mount it' }) });
        expect(read.texts).toContain('WEB-7');
        expect(read.texts).not.toContain('No access');
        const unread = drawn({ records: linked });
        expect(unread.texts).toContain('No access');
        expect(unread.texts).not.toContain('WEB-7');
    });

    it("draws a multi-line drawing's cores, more marks than its single-line twin", () => {
        const marks = (records: readonly unknown[]) => drawn({ records: stored(records) }).calls.filter((c) => c !== 'text').length;
        expect(marks(MULTI_LINE_RECORDS)).toBeGreaterThan(marks([DOCUMENT, ...MULTI_LINE_RECORDS.slice(1)]));
    });

    it("writes the names of a circuit's cores apart", () => {
        const doc = createPdfDocument({ reportTitle: 'T', tenantName: 'W', generatedAt: '2026-12-02T10:00:00.000Z' });
        const written = jest.spyOn(doc, 'text');
        const words = { noAccess: '', notToScale: '', titleBlock: {} as ElectricalDrawingInput['words']['titleBlock'], facing: () => '' };
        drawElectricalDrawing(doc, { itemRef: () => null, words, records: stored(MULTI_LINE_RECORDS) }, AREA);
        doc.end();
        const row = (name: string) => Number((written.mock.calls as unknown[][]).find(([text]) => text === name)![2]);
        expect(Math.abs(row('W1+') - row('W1-'))).toBeGreaterThanOrEqual(11);
    });

    it('has nothing to draw on an empty canvas, and never draws one larger than it is', () => {
        expect(drawn({ records: stored([DOCUMENT, PAGE]) }).answer).toBeNull();
        expect(drawn({ records: RECORDS }).answer!.scale).toBeLessThanOrEqual(1);
    });

    it('sizes an underlay for its printed size, never past the edge', () => {
        const named = new Set([UNDERLAY.shapeId]);
        const roomy = { width: 100_000, height: 100_000 };
        // At full scale and 72 dpi a unit is a pixel.
        expect(underlayPixelSizes(RECORDS, named, roomy, { dpi: 72, maxEdge: 5000 }).get(UNDERLAY.shapeId)).toEqual({ width: IMAGE.props.w, height: IMAGE.props.h });
        expect(underlayPixelSizes(RECORDS, named, roomy, { dpi: 7200, maxEdge: 400 }).get(UNDERLAY.shapeId)).toEqual({ width: 400, height: 400 });
    });
});

describe('the PDF', () => {
    it('holds the notices, the drawing on its own page, the tables and what is not in it', async () => {
        const { pages, text } = await render('en');
        expect(pages[1]).toContain('It is not a declaration');
        expect(pages[1]).toContain('System data');
        expect(pages[2]).toContain('Single-line diagram');
        expect(pages[2]).toContain('INV1');
        // The drawing is wider than high, so its page lies sideways and the tables start an upright one.
        expect(pages[3]).toContain('Not drawn: held');
        expect(pages[4]).toContain('String table');
        expect(pages[4]).toContain('Insulation resistance (MΩ)');
        expect(text).toContain('Equipment list');
        expect(text).toContain('1 underlay on the drawing is not drawn in this pack');
        expect(text.replace(/ /g, '')).toContain('e'.repeat(64));
    });

    it('draws stored text inert, with no link and no script', async () => {
        const { raw, text } = await render('en');
        expect(text).toContain('Покрив <script>alert(1)</script> [x](javascript:alert(1))evil');
        expect(text).toContain('Inverter <i>datasheet</i>.pdf');
        expect(raw).not.toContain('/URI');
        expect(raw).not.toContain('/JavaScript');
    });

    it('is Bulgarian in a Bulgarian workspace', async () => {
        const { text } = await render('bg');
        expect(text).toContain('Комплект документация');
        expect(text).toContain('Еднолинейна схема');
        expect(text).toContain('Изолационно съпротивление (MΩ)');
        expect(text).toContain('Защитни проводници (PE)');
        expect(text).not.toContain('modules.pm');
    });

    it('names a multi-line drawing as one', async () => {
        const records = stored(MULTI_LINE_RECORDS);
        const over = { records, pack: electricalPackOf(records), underlays: [], underlayImages: new Map() };
        const [en, bg] = [await render('en', over), await render('bg', over)];
        expect(en.pages[2]).toContain('Multi-line diagram');
        expect(bg.pages[2]).toContain('Многолинейна схема');
        expect(en.text + bg.text).not.toMatch(/Single-line diagram|Еднолинейна схема/);
    });

    it('turns the page of a wide drawing sideways, and no other', async () => {
        const pagesOf = (raw: string) => [...raw.matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g)].map(([, w, h]) => (Number(w) > Number(h) ? 'sideways' : 'upright'));
        const over = { underlays: [], underlayImages: new Map() };
        const high = stored(MULTI_LINE_RECORDS);
        const upright = pagesOf((await render('en', { ...over, records: high })).raw);
        expect(new Set(upright)).toEqual(new Set(['upright']));
        const inverter = high.find((r) => r.typeName === 'shape' && r.type === 'islestone-electrical')!;
        const wide = await render('en', { ...over, records: [...high, { ...inverter, id: 'shape:far', x: 1_400 } as CanvasRecord] });
        expect(pagesOf(wide.raw)).toEqual(['upright', 'upright', 'sideways', ...upright.slice(3)]);
        // Headed and numbered as the others are.
        expect(wide.pages[2]).toMatch(/Multi-line diagram .* Page 2 of \d+/);
    });

    it('says the scale under the drawing, also where the drawing fills its page', async () => {
        const high = stored(MULTI_LINE_RECORDS);
        const inverter = high.find((r) => r.typeName === 'shape' && r.type === 'islestone-electrical')!;
        for (const at of [{ y: 2_400 }, { x: 2_400 }, {}]) {
            const { pages } = await render('en', { underlays: [], underlayImages: new Map(), records: [...high, { ...inverter, id: 'shape:far', ...at } as CanvasRecord] });
            expect(pages[2]).toMatch(/Multi-line diagram .*Drawn at \d+ % of the canvas's size/);
        }
    });

    it('says when nothing is on the drawing yet', async () => {
        const records = stored([DOCUMENT, PAGE]);
        const { text } = await render('en', { records, pack: electricalPackOf(records), savedAt: null, underlays: [], underlayImages: new Map(), datasheets: [] });
        expect(text).toContain('The drawing has nothing on it yet.');
        expect(text).toContain('The drawing has not been saved yet.');
        expect(text).toContain('No files are attached to this canvas.');
    });
});
