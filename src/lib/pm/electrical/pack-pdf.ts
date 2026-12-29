/**
 * An electrical design's documentation pack as a PDF (Islestone module A34j;
 * Islestone's `src/lib/pdf/electrical-pack-document.ts`, sub-phase 4.6g, same
 * licensor; its owner decisions 408, 417 and 593), drawn with the Platform's PDF kit:
 * its cover, header, footer and font (Noto Sans, Cyrillic included), its section
 * titles, its tables and its dates in UTC.
 *
 * What the pack's print view shows, in its order and in its words
 * (`pack-words.ts`, `table-words.ts`): the two notices, the title block, the system
 * data, the drawing on a page of its own (`./pack-drawing.ts`) with its underlays
 * listed under it, the string table in two parts to fit a portrait page with its
 * commissioning columns left to fill in, the equipment by section, the protective
 * earth conductors, the equipment list, the canvas's files with their hashes and what
 * the pack does not hold. The cover and the footers carry the stored drawing's
 * SHA-256. **No check's result is drawn**: nothing here is a verification.
 *
 * Every string is drawn as text (`src/lib/pm/pdf-draw.ts`).
 *
 * Server only (PDFKit, fonts read from disk).
 */
import { createTranslator } from 'next-intl';

import { deviceRow, missingLines, PACK_DEVICE_COLUMNS, PACK_UNDERLAY_COLUMNS, systemDataLines, underlayRow } from '@/components/pm/canvas/electrical/pack-words';
import { billOfMaterialsWords, cableText, drawingHeading, printedRows, stringTableWords, tableLanguage, type ElectricalTranslator, type TableLanguage } from '@/components/pm/canvas/electrical/table-words';
import { formatBytes } from '@/lib/format-bytes';
import { workspaceMessages } from '@/lib/i18n/workspace-text';
import type { Locale } from '@/lib/locale-constants';
import { addCoverPage, applyHeadersAndFooters, SAFE_BOTTOM_Y } from '@/lib/pdf/layout';
import { BRAND, CONTENT_WIDTH, createPdfDocument, FONT, MARGINS, PAGE_HEIGHT, PAGE_WIDTH } from '@/lib/pdf/pdfKitFactory';
import { addKeyValueBlock, addSectionTitle, addSpacer } from '@/lib/pdf/sections';
import { autoColumnWidths, renderTable } from '@/lib/pdf/table';
import type { ReportMeta } from '@/lib/pdf/types';
import { reportDates, type ReportWording } from '@/lib/pdf/wording';
import type { CanvasRecord } from '@/lib/pm/canvas/schema';
import { line, PDF_MADE_WITH, pdfBytesOf, room, say } from '@/lib/pm/pdf-draw';

import { PACK_DEVICE_SECTION_IDS, type ElectricalPack, type PackDatasheet, type PackUnderlayLine } from './pack';
import { drawElectricalDrawing, roomiest, type DrawingItemRef, type DrawingUnderlayImage, type ElectricalDrawingWords } from './pack-drawing';
import { TITLE_BLOCK_FIELDS } from './spec';
import { billOfMaterialsExport, STRING_TABLE_COLUMNS, stringTableExport, type StringTableColumn } from './tables';

/** Where the pack's words live; the kit's are `workspaceText.reports`. */
const NAMESPACE = 'modules.pm.electrical';

/** The pack's words in the document's language, with `has()`, which `workspaceTranslator` does not carry: a value's unit or option may have none. */
export async function packPdfWords(locale: Locale): Promise<ElectricalTranslator> {
    return createTranslator({ locale, messages: await workspaceMessages(locale, [NAMESPACE]), namespace: NAMESPACE }) as unknown as ElectricalTranslator;
}

export interface ElectricalPackPdfInput {
    workspaceName: string;
    pageTitle: string;
    /** When the drawing was last stored; null when never. */
    savedAt: Date | null;
    generatedAt: Date;
    /** The stored drawing's SHA-256. */
    contentHash: string;
    pack: ElectricalPack;
    records: readonly CanvasRecord[];
    /** The work items the drawing names, as the person who asked may read them; one absent is "No access". */
    items: ReadonlyMap<string, { key: string; title: string }>;
    datasheets: readonly PackDatasheet[];
    /** The drawing's underlays, each drawn or named with why not. */
    underlays: readonly PackUnderlayLine[];
    /** The pictures of the underlays drawn, by image shape id. */
    underlayImages: ReadonlyMap<string, DrawingUnderlayImage>;
    /** The kit's wording and the document's language. */
    wording: ReportWording;
    /** The pack's own words (`packPdfWords`). */
    words: ElectricalTranslator;
}

const NOTE = { size: 8, colour: BRAND.slate } as const;
/** A name on the cover, which has room for two lines of it. */
const short = (text: string) => (text.length > 110 ? `${text.slice(0, 110)}…` : text);

/** The string table's columns in two tables, each led by the string's own name. */
const STRING_PARTS: ReadonlyArray<ReadonlyArray<readonly [StringTableColumn, number]>> = [
    [['designation', 1], ['inputs', 1.5], ['module', 1.4], ['modulesInSeries', 1.1], ['stringsInParallel', 1.1], ['azimuthDeg', 0.9], ['tiltDeg', 0.9], ['layouts', 1.4], ['placedModules', 1.1]],
    [['designation', 1], ['vocMaxV', 0.8], ['vmpHotV', 1], ['vmpColdV', 1], ['iscA', 0.6], ['fuses', 1.3], ['cables', 1.6], ['measuredVocV', 1.1], ['measuredIscA', 1.1], ['insulationResistanceMohm', 1.4]],
];

function section(doc: PDFKit.PDFDocument, title: string): void {
    addSpacer(doc, 10);
    // The heading, with a table's own heading and its first row.
    room(doc, 120);
    addSectionTitle(doc, title);
}

const CELL_PADDING = 4;

/** The page's width shared by weight, no column narrower than its heading's longest word: PDFKit breaks one that does not fit, its space counted. */
function columnWidths(doc: PDFKit.PDFDocument, headers: readonly string[], weights: readonly number[], fontSize: number): number[] {
    doc.fontSize(fontSize).font(FONT.bold);
    const least = headers.map((header) => Math.max(...header.split(/\s+/).map((word) => doc.widthOfString(`${word} `))) + CELL_PADDING * 2 + 1);
    doc.font(FONT.regular);
    const held = new Set<number>();
    for (;;) {
        const free = weights.reduce((sum, weight, i) => (held.has(i) ? sum : sum + weight), 0);
        const left = least.reduce((width, own, i) => (held.has(i) ? width - own : width), CONTENT_WIDTH);
        const widths = weights.map((weight, i) => (held.has(i) ? least[i]! : (left * weight) / free));
        const narrow = widths.findIndex((width, i) => !held.has(i) && width < least[i]!);
        if (narrow === -1) return widths;
        held.add(narrow);
        // The headings alone are wider than the page: shared by weight after all.
        if (held.size === weights.length) return autoColumnWidths([...weights]);
    }
}

function table(doc: PDFKit.PDFDocument, headers: readonly string[], rows: ReadonlyArray<readonly string[]>, weights: readonly number[], fontSize = 7.5): void {
    room(doc, 60);
    const widths = columnWidths(doc, headers, weights, fontSize);
    // An empty cell is drawn empty, never as a dash: the commissioning columns are there to be written in.
    doc.y = renderTable(
        doc,
        headers.map((header, i) => ({ key: String(i), header, width: widths[i] ?? 0 })),
        rows.map((row) => Object.fromEntries(row.map((cell, i) => [String(i), line(cell) || ' ']))),
        { startY: doc.y, fontSize, rowPadding: CELL_PADDING, wrapHeader: true },
    );
    doc.x = MARGINS.left;
    addSpacer(doc, 8);
}

const keyValues = (doc: PDFKit.PDFDocument, pairs: ReadonlyArray<readonly [string, string]>) => addKeyValueBlock(doc, pairs.map(([key, value]): [string, string] => [key, line(value)]));

/** The words the drawing itself carries, as the canvas writes them. */
function drawingWords({ t }: TableLanguage): ElectricalDrawingWords {
    return {
        noAccess: t('workItem.noAccess'),
        notToScale: t('layout.notToScale'),
        titleBlock: Object.fromEntries(TITLE_BLOCK_FIELDS.map((f) => [f, t(`titleBlock.${f}`)])) as ElectricalDrawingWords['titleBlock'],
        facing: (tilt, azimuth) => [tilt === undefined ? '' : t('layout.tilt', { value: tilt }), azimuth === undefined ? '' : t('layout.azimuth', { value: azimuth })].filter((part) => part !== '').join(', '),
    };
}

/** Kept free under the drawing: the gap and the line that says its scale (`say` asks for 2.4 times its letters' size). */
const SCALE_NOTE_HEIGHT = 8 + Math.ceil(NOTE.size * 2.4);

/** The most room the drawing has on its page, upright or turned sideways. */
const UPRIGHT = { layout: 'portrait', width: CONTENT_WIDTH, height: SAFE_BOTTOM_Y - MARGINS.top } as const;
const SIDEWAYS = { layout: 'landscape', width: PAGE_HEIGHT - MARGINS.left - MARGINS.right, height: PAGE_WIDTH - (PAGE_HEIGHT - SAFE_BOTTOM_Y) - MARGINS.top } as const;

/** The page the drawing goes on: sideways where that prints it larger. The scale read for its room is never below the one it is drawn at. */
export const packDrawingRoom = (records: readonly CanvasRecord[], underlays: ReadonlySet<string>) => roomiest<typeof UPRIGHT | typeof SIDEWAYS>(records, underlays, UPRIGHT, SIDEWAYS);

/** The drawing on a page of its own, how far it was scaled down, and its underlays. */
function drawingPage(doc: PDFKit.PDFDocument, language: TableLanguage, input: ElectricalPackPdfInput): void {
    const { t, number } = language;
    const page = packDrawingRoom(input.records, new Set(input.underlayImages.keys()));
    // The page's options stand in for the document's, so its size and margins are said again.
    doc.addPage({ size: 'A4', margins: { ...MARGINS }, layout: page.layout });
    doc.y = MARGINS.top;
    addSectionTitle(doc, drawingHeading(t, input.records));
    const top = doc.y;
    const itemRef = (id: string): DrawingItemRef => input.items.get(id) ?? null;
    const drawn = drawElectricalDrawing(doc, { records: input.records, itemRef, words: drawingWords(language), underlays: input.underlayImages }, { x: MARGINS.left, y: top, width: page.width, height: MARGINS.top + page.height - top - SCALE_NOTE_HEIGHT });
    doc.y = top + (drawn ? drawn.height + 8 : 0);
    say(doc, drawn ? t('pack.pdf.scale', { percent: number(Math.max(1, Math.round(drawn.scale * 100))) }) : t('pack.pdf.nothingDrawn'), NOTE);
    if (input.underlays.length === 0) return;
    // The tables are laid out for an upright page.
    if (page.layout === 'landscape') {
        doc.addPage();
        doc.y = MARGINS.top;
    }
    section(doc, t('pack.underlays.heading'));
    say(doc, t('pack.underlays.intro'), NOTE);
    addSpacer(doc, 4);
    table(
        doc,
        [...PACK_UNDERLAY_COLUMNS.map((c) => t(`pack.underlays.columns.${c}`)), t('pack.datasheets.columns.sha256')],
        input.underlays.map((u, i) => [...underlayRow(language, i, u), u.sha256 ?? '']),
        [0.4, 2.2, 2.2, 3.2],
        7,
    );
}

function stringTable(doc: PDFKit.PDFDocument, language: TableLanguage, pack: ElectricalPack): void {
    const { t } = language;
    doc.addPage();
    doc.y = MARGINS.top;
    addSectionTitle(doc, t('tables.strings.heading'));
    const strings = stringTableExport(pack.tables.stringTable, stringTableWords(language), { spreadsheet: false });
    if (strings.rows.length === 0) return say(doc, t('tables.strings.empty'), NOTE);
    const rows = printedRows(strings.rows, language);
    for (const part of STRING_PARTS) {
        const at = part.map(([column]) => STRING_TABLE_COLUMNS.indexOf(column));
        table(doc, at.map((i) => strings.header[i] ?? ''), rows.map((row) => at.map((i) => row[i] ?? '')), part.map(([, weight]) => weight), 7);
    }
}

function devices(doc: PDFKit.PDFDocument, language: TableLanguage, pack: ElectricalPack): void {
    const { t } = language;
    for (const id of PACK_DEVICE_SECTION_IDS) {
        section(doc, t(`pack.sections.${id}`));
        if (pack.devices[id].length === 0) say(doc, t('pack.devices.empty'), NOTE);
        else table(doc, PACK_DEVICE_COLUMNS.map((c) => t(`pack.devices.columns.${c}`)), pack.devices[id].map((d) => deviceRow(language, d)), [1, 1.3, 1.5, 1.1, 3.4]);
        if (id !== 'earthing') continue;
        room(doc, 60);
        say(doc, t('pack.earthingConductors.heading'), { size: 10, bold: true });
        addSpacer(doc, 4);
        if (pack.earthingConductors.length === 0) say(doc, t('pack.earthingConductors.empty'), NOTE);
        else table(doc, [t('pack.devices.columns.designation'), t('pack.earthingConductors.cable')], pack.earthingConductors.map((c) => [c.designation, cableText(language, c)]), [1, 4]);
    }
}

function equipmentAndFiles(doc: PDFKit.PDFDocument, language: TableLanguage, input: ElectricalPackPdfInput): void {
    const { t, number } = language;
    const { billOfMaterials } = input.pack.tables;
    section(doc, t('pack.sections.equipment'));
    if (billOfMaterials.conductorMarginPct > 0) say(doc, t('print.marginApplied', { margin: number(billOfMaterials.conductorMarginPct) }), NOTE);
    const bill = billOfMaterialsExport(billOfMaterials, billOfMaterialsWords(language), { spreadsheet: false });
    if (bill.rows.length === 0) say(doc, t('tables.bill.empty'), NOTE);
    else table(doc, bill.header, printedRows(bill.rows, language), [1.4, 2.6, 0.9, 0.7, 1, 1.8]);

    section(doc, t('pack.sections.datasheets'));
    say(doc, t('pack.datasheets.intro'), NOTE);
    addSpacer(doc, 4);
    if (input.datasheets.length === 0) say(doc, t('pack.datasheets.empty'), NOTE);
    else
        table(
            doc,
            (['name', 'size', 'state', 'sha256'] as const).map((c) => t(`pack.datasheets.columns.${c}`)),
            input.datasheets.map((d) => [d.name, formatBytes(d.bytes, input.wording.locale), t(`pack.datasheets.state.${d.state}`), d.sha256 ?? '']),
            [2.4, 0.8, 0.9, 3.2],
            7,
        );
}

/** The whole pack as a PDF's bytes. */
export function renderElectricalPackPdf(input: ElectricalPackPdfInput): Promise<Buffer> {
    const { pack, wording, words: t } = input;
    const language = tableLanguage(t, wording.locale);
    const title = line(input.pageTitle);
    const meta: ReportMeta = {
        wording,
        madeWith: PDF_MADE_WITH,
        tenantName: line(input.workspaceName),
        reportTitle: t('pack.heading'),
        reportSubtitle: short(title),
        generatedAt: input.generatedAt.toISOString(),
        contentHash: input.contentHash,
    };
    const doc = createPdfDocument(meta);
    addCoverPage(doc, meta);

    doc.addPage();
    doc.y = MARGINS.top;
    addSectionTitle(doc, t('pack.pdf.about'));
    keyValues(doc, [
        [t('pack.pdf.design'), title],
        [t('pack.pdf.savedAt'), input.savedAt ? reportDates(wording).dateTime(input.savedAt) : t('pack.pdf.neverSaved')],
        [t('pack.pdf.drawingHash'), input.contentHash],
    ]);
    say(doc, t('pack.notice'));
    addSpacer(doc, 6);
    say(doc, t('print.notice'));

    section(doc, t('titleBlock.heading'));
    const block = pack.tables.titleBlock;
    if (block) keyValues(doc, TITLE_BLOCK_FIELDS.map((field) => [t(`titleBlock.${field}`), block[field] ?? '']));
    else say(doc, t('print.withoutTitleBlock'), NOTE);
    section(doc, t('pack.sections.system'));
    keyValues(doc, systemDataLines(language, pack));

    drawingPage(doc, language, input);
    stringTable(doc, language, pack);
    devices(doc, language, pack);
    equipmentAndFiles(doc, language, input);

    section(doc, t('pack.sections.missing'));
    for (const missing of missingLines(language, input.underlays)) say(doc, `• ${missing}`);

    applyHeadersAndFooters(doc, meta);
    return pdfBytesOf(doc);
}
