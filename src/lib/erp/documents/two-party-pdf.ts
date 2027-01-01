/**
 * The page an invoice, a note and a self-charge protocol share: who supplies
 * and who buys side by side, the lines, the VAT per rate and the totals, then
 * what else the law asks to be said. It draws words and figures already
 * chosen (`TwoPartyDocument`), so what a document says is tested without a
 * PDF. Server only (PDFKit, fonts read from disk).
 */
import { BRAND, CONTENT_WIDTH, createPdfDocument, FONT, MARGINS, PAGE_HEIGHT, PAGE_WIDTH } from '@/lib/pdf/pdfKitFactory';
import { SAFE_BOTTOM_Y } from '@/lib/pdf/layout';
import { renderTable } from '@/lib/pdf/table';
import type { TableColumn } from '@/lib/pdf/types';

export interface PrintedParty {
    readonly heading: string;
    readonly name: string;
    readonly details: readonly string[];
}

export interface TwoPartyDocument {
    readonly title: string;
    readonly number: string;
    /** Under the title: what it relates to, the days. */
    readonly facts: readonly string[];
    /** Printed across every page of a document that no longer stands. */
    readonly stamp: string | null;
    /** Printed first and last on every page of a paper made in a rehearsal. */
    readonly testMark: string | null;
    readonly supplier: PrintedParty;
    readonly buyer: PrintedParty;
    readonly columns: readonly TableColumn[];
    readonly rows: readonly Readonly<Record<string, string>>[];
    readonly rates: readonly string[];
    readonly totals: readonly { readonly label: string; readonly amount: string; readonly strong: boolean }[];
    readonly notes: readonly string[];
    readonly digest: string;
    readonly pageOf: (page: number, total: number) => string;
}

const GAP = 24;
const COLUMN = (CONTENT_WIDTH - GAP) / 2;
const TOTALS_WIDTH = 260;
const FOOTER_Y = PAGE_HEIGHT - 30;
const TEST_MARK_Y = [16, PAGE_HEIGHT - 16];

function drawParty(doc: PDFKit.PDFDocument, party: PrintedParty, x: number, y: number): number {
    doc.font(FONT.regular).fontSize(7.5).fillColor(BRAND.slate).text(party.heading, x, y, { width: COLUMN });
    doc.font(FONT.bold).fontSize(10.5).fillColor(BRAND.navy).text(party.name, x, doc.y + 2, { width: COLUMN });
    doc.font(FONT.regular).fontSize(8.5);
    for (const line of party.details) doc.text(line, x, doc.y + 1, { width: COLUMN });
    return doc.y;
}

function drawEdges(doc: PDFKit.PDFDocument, d: TwoPartyDocument): void {
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
        doc.switchToPage(i);
        if (d.stamp) {
            doc.save();
            doc.font(FONT.bold).fontSize(64).fillColor(BRAND.red).opacity(0.12);
            const w = doc.widthOfString(d.stamp);
            doc.translate(PAGE_WIDTH / 2, PAGE_HEIGHT / 2).rotate(-35, { origin: [0, 0] }).text(d.stamp, -w / 2, -32, { lineBreak: false, height: 80 });
            doc.restore();
        }
        if (d.testMark) {
            doc.save();
            doc.font(FONT.bold).fontSize(8).fillColor(BRAND.red);
            for (const y of TEST_MARK_Y) doc.text(d.testMark, MARGINS.left, y, { width: CONTENT_WIDTH, align: 'center', lineBreak: false, height: 10 });
            doc.restore();
        }
        doc.save();
        doc.moveTo(MARGINS.left, FOOTER_Y - 6).lineTo(PAGE_WIDTH - MARGINS.right, FOOTER_Y - 6).strokeColor(BRAND.medGray).lineWidth(0.5).stroke();
        doc.font(FONT.regular).fontSize(6.5).fillColor(BRAND.slate).text(d.digest, MARGINS.left, FOOTER_Y, { lineBreak: false, height: 12 });
        doc.text(d.pageOf(i - range.start + 1, range.count), PAGE_WIDTH - MARGINS.right - 90, FOOTER_Y, { width: 90, align: 'right', lineBreak: false, height: 12 });
        doc.restore();
    }
}

export async function renderTwoPartyPdf(d: TwoPartyDocument, issuedAt: Date): Promise<Buffer> {
    const doc = createPdfDocument({
        reportTitle: `${d.title} ${d.number}`, reportSubtitle: d.supplier.name, tenantName: d.supplier.name, generatedAt: issuedAt.toISOString(), madeWith: null,
    });
    const chunks: Buffer[] = [];
    const done = new Promise<Buffer>((resolve, reject) => {
        doc.on('data', (c: Buffer) => chunks.push(c));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
    });
    const left = MARGINS.left;
    let y = MARGINS.top;
    const ensure = (height: number) => {
        if (y + height <= SAFE_BOTTOM_Y) return;
        doc.addPage();
        y = MARGINS.top;
    };

    doc.font(FONT.bold).fontSize(18).fillColor(BRAND.navy).text(d.title, left, y, { width: COLUMN });
    doc.fontSize(12).text(d.number, left, doc.y + 2, { width: COLUMN });
    const titleBottom = doc.y;
    doc.font(FONT.regular).fontSize(8.5).fillColor(BRAND.navy);
    doc.y = y + 4;
    for (const fact of d.facts) doc.text(fact, left + COLUMN + GAP, doc.y + 1, { width: COLUMN, align: 'right' });
    y = Math.max(titleBottom, doc.y) + 14;
    doc.moveTo(left, y).lineTo(left + CONTENT_WIDTH, y).strokeColor(BRAND.medGray).lineWidth(0.5).stroke();
    y += 10;
    y = Math.max(drawParty(doc, d.supplier, left, y), drawParty(doc, d.buyer, left + COLUMN + GAP, y)) + 16;

    y = renderTable(doc, [...d.columns], d.rows.map((r) => ({ ...r })), { startY: y, fontSize: 8, rowPadding: 4, wrapHeader: true }) + 12;

    const boxX = left + CONTENT_WIDTH - TOTALS_WIDTH;
    for (const rate of d.rates) {
        ensure(14);
        doc.font(FONT.regular).fontSize(8).fillColor(BRAND.slate).text(rate, boxX, y, { width: TOTALS_WIDTH, align: 'right' });
        y = doc.y + 2;
    }
    y += 4;
    for (const total of d.totals) {
        const size = total.strong ? 11 : 9;
        ensure(size + 10);
        if (total.strong) {
            doc.moveTo(boxX, y).lineTo(boxX + TOTALS_WIDTH, y).strokeColor(BRAND.navy).lineWidth(0.75).stroke();
            y += 4;
        }
        doc.font(total.strong ? FONT.bold : FONT.regular).fontSize(size).fillColor(BRAND.navy);
        doc.text(total.label, boxX, y, { width: TOTALS_WIDTH * 0.55, lineBreak: false, height: size + 4 });
        doc.text(total.amount, boxX + TOTALS_WIDTH * 0.55, y, { width: TOTALS_WIDTH * 0.45, align: 'right', lineBreak: false, height: size + 4 });
        y += size + 6;
    }
    y += 12;
    for (const note of d.notes) {
        doc.font(FONT.regular).fontSize(8.5);
        ensure(doc.heightOfString(note, { width: CONTENT_WIDTH }) + 3);
        doc.fillColor(BRAND.navy).text(note, left, y, { width: CONTENT_WIDTH });
        y = doc.y + 3;
    }
    drawEdges(doc, d);
    doc.end();
    return done;
}
