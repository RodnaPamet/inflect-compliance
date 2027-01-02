/**
 * THE BOOK OF OVERTIME and the year's report on paper (Inflect Business
 * P32.3): what an employer keeps under КТ чл. 149, ал. 1 and hands to the
 * Labour Inspectorate under ал. 2, to be signed by hand. It is the employer's
 * paper, so the file names no program as its maker.
 *
 * Server only (PDFKit, fonts read from disk).
 */
import { REHEARSAL_MARK } from '@/lib/erp/cutover/test-mark';
import { bookCells, bookColumns, bookLaw, bookTitle, emptyWords, pageWords, reportLines, signatureWords, type BookLocale } from './overtime-book';
import type { OvertimeBookView } from './labour-wire';
import { SAFE_BOTTOM_Y } from '@/lib/pdf/layout';
import { BRAND, CONTENT_WIDTH, createPdfDocument, FONT, MARGINS, PAGE_HEIGHT, PAGE_WIDTH } from '@/lib/pdf/pdfKitFactory';
import { renderTable } from '@/lib/pdf/table';

const LINE_HEIGHT = 12;
const SIGNATURE_HEIGHT = 60;

export async function renderOvertimeBook(
    view: OvertimeBookView, what: 'BOOK' | 'REPORT', locale: BookLocale, printed: { readonly at: Date; readonly rehearsal: boolean },
): Promise<Buffer> {
    const title = `${bookTitle(what, locale)}, ${view.year}`;
    const doc = createPdfDocument({ reportTitle: title, reportSubtitle: '', tenantName: view.employerName, generatedAt: printed.at.toISOString(), madeWith: null });
    const chunks: Buffer[] = [];
    const done = new Promise<Buffer>((resolve, reject) => {
        doc.on('data', (chunk: Buffer) => chunks.push(chunk));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
    });
    const left = MARGINS.left;
    doc.font(FONT.bold).fontSize(15).fillColor(BRAND.navy).text(title, left, MARGINS.top - 15, { width: CONTENT_WIDTH });
    doc.fontSize(11).text(view.employerName, left, doc.y + 2, { width: CONTENT_WIDTH });
    doc.font(FONT.regular).fontSize(8).fillColor(BRAND.slate).text(bookLaw(what, locale), left, doc.y + 4, { width: CONTENT_WIDTH });
    let y = doc.y + 10;
    if (what === 'REPORT') {
        doc.fontSize(9.5).fillColor(BRAND.navy);
        const labelWidth = CONTENT_WIDTH * 0.6;
        for (const [label, value] of reportLines(view, locale)) {
            const height = Math.max(doc.heightOfString(label, { width: labelWidth }), doc.heightOfString(value, { width: CONTENT_WIDTH - labelWidth - 10 })) + 6;
            if (y + height > SAFE_BOTTOM_Y) {
                doc.addPage();
                y = MARGINS.top;
            }
            doc.text(label, left, y, { width: labelWidth });
            doc.text(value, left + labelWidth + 10, y, { width: CONTENT_WIDTH - labelWidth - 10, align: 'right' });
            doc.moveTo(left, y + height - 3).lineTo(left + CONTENT_WIDTH, y + height - 3).strokeColor(BRAND.medGray).lineWidth(0.3).stroke();
            y += height;
        }
    } else if (view.rows.length === 0) {
        doc.fontSize(9.5).fillColor(BRAND.navy).text(emptyWords(locale), left, y, { width: CONTENT_WIDTH });
        y = doc.y;
    } else {
        const columns = bookColumns(locale);
        const all = columns.reduce((n, c) => n + c.weight, 0);
        y = renderTable(
            doc, columns.map((c) => ({ key: c.key, header: c.header, width: (CONTENT_WIDTH * c.weight) / all })), view.rows.map((r) => bookCells(r, locale)),
            { startY: y, fontSize: 7, rowPadding: 3, wrapHeader: true, columnLines: true },
        );
    }
    if (y + SIGNATURE_HEIGHT > SAFE_BOTTOM_Y) {
        doc.addPage();
        y = MARGINS.top;
    }
    doc.moveTo(left, y + 44).lineTo(left + CONTENT_WIDTH / 2, y + 44).strokeColor(BRAND.slate).lineWidth(0.5).stroke();
    doc.font(FONT.regular).fontSize(7).fillColor(BRAND.slate).text(signatureWords(locale), left, y + 47, { width: CONTENT_WIDTH / 2, lineBreak: false, height: LINE_HEIGHT });

    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
        doc.switchToPage(range.start + i);
        // A height keeps PDFKit from turning the page.
        const stamp = { lineBreak: false, height: LINE_HEIGHT } as const;
        doc.font(FONT.regular).fontSize(7).fillColor(BRAND.slate).text(pageWords(i + 1, range.count, locale), PAGE_WIDTH - MARGINS.right - 120, PAGE_HEIGHT - 30, { ...stamp, width: 120, align: 'right' });
        if (printed.rehearsal) {
            for (const at of [20, PAGE_HEIGHT - 44]) doc.font(FONT.bold).fontSize(9).fillColor(BRAND.navy).text(REHEARSAL_MARK, left, at, { ...stamp, width: CONTENT_WIDTH, align: 'center' });
        }
    }
    doc.end();
    return done;
}
