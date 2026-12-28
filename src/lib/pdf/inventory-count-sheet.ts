/**
 * THE PRINTED SHEET OF A TEST COUNT (Infleqt Audit 7b): what is counted in the
 * store and signed there, a sheet for each place, in the language of whoever
 * prints it. It is blind, as the screen is: it has no quantity or value of the
 * book and no number that anybody counted. After each sheet comes the auditor's memo
 * of that place, on a page of its own.
 *
 * Server only (PDFKit, fonts read from disk).
 */
import { BRAND, CONTENT_WIDTH, createPdfDocument, FONT, MARGINS, PAGE_HEIGHT, PAGE_WIDTH } from './pdfKitFactory';
import { SAFE_BOTTOM_Y } from './layout';
import { renderTable } from './table';
import type { TableColumn } from './types';
import { reportDates, type ReportWording } from './wording';

/** Rows to write on: after the lines, for what is found there, and on a sheet without any. */
const ROWS_FOR_FOUND = 3;
// As many as leave the signatures on the same page.
const ROWS_ON_AN_EMPTY_SHEET = 18;
const TO_WRITE_ON = '______________________';

export interface CountSheetInput {
    client: string;
    /** Null: the workspace has none. */
    firm: string | null;
    audit: string;
    number: number;
    label: string;
    /** Null: to be written. */
    day: { countedOn: string; countMoment: 'START_OF_DAY' | 'END_OF_DAY' } | null;
    /** How many draws exist from its list; 0 without one. */
    drawsFromList: number;
    printedAt: Date;
    memoTitle: string;
    sheets: Array<{
        place: string;
        lines: Array<{ code: string | null; name: string | null; unit: string | null }>;
        lastReceiptNo: string | null;
        lastIssueNo: string | null;
        countedByNames: string | null;
        attendedByNames: string | null;
        /** In the words of the sheet. What was not answered has nothing marked. */
        memo: Array<{ question: string; answers: Array<{ text: string; chosen: boolean }>; note: string | null }>;
        day: CountSheetInput['day'];
    }>;
}

/** What each sheet says. Pure, so tests read the words without a PDF. */
export function countSheetPages(input: CountSheetInput, wording: ReportWording) {
    const t = (key: string, values?: Record<string, string | number>) => wording.t(`inventoryCount.${key}`, values);
    const dates = reportDates(wording);
    const say = (key: string, name: string, value: string | null) => t(key, { [name]: value ?? TO_WRITE_ON });
    return input.sheets.map((sheet, i) => {
        const day = sheet.day ?? input.day;
        const blank = Array.from({ length: sheet.lines.length === 0 ? ROWS_ON_AN_EMPTY_SHEET : ROWS_FOR_FOUND }, () => ({ code: null, name: null, unit: null }));
        const [count, place, when, ofSheets] = [
            t('number', { number: input.number, label: input.label }),
            t('place', { place: sheet.place || t('noPlace') }),
            day === null ? say('day', 'day', null) : `${t('day', { day: dates.dateShort(day.countedOn) })}, ${t(day.countMoment)}`,
            t('sheet', { number: i + 1, total: input.sheets.length }),
        ];
        return {
            head: [...(input.firm === null ? [] : [t('firm', { firm: input.firm })]), input.audit, count, place, when],
            /** At the top of each further page: a page that comes loose says whose it is. */
            again: [`${ofSheets} · ${input.client} · ${count}`, `${place} · ${when}`],
            sheet: ofSheets,
            rows: [...sheet.lines, ...blank].map(({ code, name, unit }) => ({ code: code ?? '', name: name ?? '', unit: unit ?? '', quantity: '', notClients: '', damaged: '', note: '' })),
            documents: [say('lastReceipt', 'number', sheet.lastReceiptNo), say('lastIssue', 'number', sheet.lastIssueNo)],
            people: [say('countedBy', 'names', sheet.countedByNames), ...(sheet.attendedByNames === null ? [] : [t('attendedBy', { names: sheet.attendedByNames })])],
            memo: sheet.memo,
        };
    });
}

const STAMP_HEIGHT = 12;

export async function renderCountSheets(input: CountSheetInput, wording: ReportWording): Promise<Buffer> {
    const t = (key: string, values?: Record<string, string | number>) => wording.t(`inventoryCount.${key}`, values);
    const doc = createPdfDocument({ reportTitle: `${t('title')} ${input.number}`, reportSubtitle: input.audit, tenantName: input.client, generatedAt: input.printedAt.toISOString() });
    doc.info.Creator = 'Infleqt Audit';
    const chunks: Buffer[] = [];
    const done = new Promise<Buffer>((resolve, reject) => {
        doc.on('data', (chunk: Buffer) => chunks.push(chunk));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
    });
    const left = MARGINS.left;
    const columns: TableColumn[] = (
        [
            ['code', 80],
            ['name', CONTENT_WIDTH - 380],
            ['unit', 50],
            ['quantity', 70],
            ['notClients', 55],
            ['damaged', 65],
            ['note', 60],
        ] as const
    ).map(([key, width]) => ({ key, width, header: t(`columns.${key}`) }));
    /** The sheet that each page of the file belongs to. */
    const sheetOf: string[] = [];
    let again: string[] = [];
    // The table turns its own pages and begins below these lines.
    doc.on('pageAdded', () => {
        doc.font(FONT.regular).fontSize(8).fillColor(BRAND.slate);
        again.forEach((line, i) => doc.text(line, left, MARGINS.top - 15 + i * STAMP_HEIGHT, { width: CONTENT_WIDTH, lineBreak: false, ellipsis: true, height: STAMP_HEIGHT }));
    });
    const FURTHER_TOP = MARGINS.top + 20;

    countSheetPages(input, wording).forEach((page, i) => {
        again = [];
        if (i > 0) doc.addPage();
        again = page.again;
        doc.font(FONT.bold).fontSize(15).fillColor(BRAND.navy).text(t('title'), left, MARGINS.top - 15, { width: CONTENT_WIDTH });
        doc.fontSize(11).text(input.client, left, doc.y + 2, { width: CONTENT_WIDTH });
        doc.font(FONT.regular).fontSize(9);
        for (const line of page.head) doc.text(line, left, doc.y + 1, { width: CONTENT_WIDTH });
        doc.fontSize(8).fillColor(BRAND.slate).text(t('howTo'), left, doc.y + 4, { width: CONTENT_WIDTH });
        if (input.drawsFromList > 0) doc.text(t('draws', { count: input.drawsFromList }), left, doc.y + 1, { width: CONTENT_WIDTH });

        let y = renderTable(doc, columns, page.rows, { startY: doc.y + 8, rowPadding: 7, wrapHeader: true, columnLines: true, altRowBg: BRAND.white }) + 12;

        // The documents, who counted and the two signatures stay together.
        doc.font(FONT.regular).fontSize(9).fillColor(BRAND.navy);
        const words = [...page.documents, ...page.people];
        const height = words.reduce((sum, line) => sum + doc.heightOfString(line, { width: CONTENT_WIDTH }) + 4, 0) + 62;
        if (y + height > SAFE_BOTTOM_Y) {
            doc.addPage();
            doc.fontSize(9).fillColor(BRAND.navy);
            y = FURTHER_TOP;
        }
        doc.y = y;
        for (const line of words) doc.text(line, left, doc.y + 4, { width: CONTENT_WIDTH });
        y = doc.y + 12;
        const half = (CONTENT_WIDTH - 40) / 2;
        [t('auditor'), t('holder')].forEach((who, side) => {
            const x = left + side * (half + 40);
            doc.font(FONT.bold).fontSize(8.5).fillColor(BRAND.navy).text(who, x, y, { width: half, lineBreak: false, height: STAMP_HEIGHT });
            doc.moveTo(x, y + 36).lineTo(x + half, y + 36).strokeColor(BRAND.slate).lineWidth(0.5).stroke();
            doc.font(FONT.regular).fontSize(7).fillColor(BRAND.slate).text(t('signature'), x, y + 39, { width: half, lineBreak: false, height: STAMP_HEIGHT });
        });

        doc.addPage();
        doc.font(FONT.bold).fontSize(12).fillColor(BRAND.navy).text(input.memoTitle, left, FURTHER_TOP, { width: CONTENT_WIDTH });
        for (const [n, { question, answers, note }] of page.memo.entries()) {
            const asked = `${n + 1}. ${question}`;
            const written = t('memoNote', { note: note ?? TO_WRITE_ON });
            doc.font(FONT.regular).fontSize(9);
            y = doc.y + 10;
            if (y + doc.heightOfString(asked, { width: CONTENT_WIDTH }) + doc.heightOfString(written, { width: CONTENT_WIDTH }) + 22 > SAFE_BOTTOM_Y) {
                doc.addPage();
                doc.font(FONT.regular).fontSize(9);
                y = FURTHER_TOP;
            }
            doc.fillColor(BRAND.navy).text(asked, left, y, { width: CONTENT_WIDTH });
            y = doc.y + 4;
            answers.forEach(({ text, chosen }, at) => {
                const x = left + 12 + at * 110;
                doc.rect(x, y, 9, 9).strokeColor(BRAND.slate).lineWidth(0.7).stroke();
                if (chosen) doc.moveTo(x + 1.5, y + 1.5).lineTo(x + 7.5, y + 7.5).moveTo(x + 7.5, y + 1.5).lineTo(x + 1.5, y + 7.5).strokeColor(BRAND.navy).lineWidth(1.2).stroke();
                doc.text(text, x + 14, y - 1, { width: 94, lineBreak: false, height: STAMP_HEIGHT });
            });
            doc.fillColor(BRAND.slate).text(written, left + 12, y + 13, { width: CONTENT_WIDTH - 12 });
        }
        while (sheetOf.length < doc.bufferedPageRange().count) sheetOf.push(page.again[0]!);
    });

    const range = doc.bufferedPageRange();
    const footer = PAGE_HEIGHT - 30;
    sheetOf.forEach((sheet, i) => {
        doc.switchToPage(range.start + i);
        doc.moveTo(left, footer - 6).lineTo(PAGE_WIDTH - MARGINS.right, footer - 6).strokeColor(BRAND.medGray).lineWidth(0.5).stroke();
        // A height keeps PDFKit from turning the page.
        doc.font(FONT.regular).fontSize(7).fillColor(BRAND.slate).text(sheet, left, footer, { width: CONTENT_WIDTH - 190, lineBreak: false, ellipsis: true, height: STAMP_HEIGHT });
        doc.text(`${t('printed', { date: reportDates(wording).dateTime(input.printedAt) })} · ${t('page', { page: i + 1, total: range.count })}`, PAGE_WIDTH - MARGINS.right - 185, footer, { width: 185, align: 'right', lineBreak: false, height: STAMP_HEIGHT });
    });
    doc.end();
    return done;
}
