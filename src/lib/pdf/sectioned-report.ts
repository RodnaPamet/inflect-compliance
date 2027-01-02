/**
 * A REPORT OF SECTIONS, drawn with the shared kit (Infleqt Audit 8e): a cover, then sections of
 * pairs, sentences, figures and tables, with the kit's header and footer on every page after the
 * cover. What the report says is built elsewhere, as plain data a test can read without a PDF;
 * this draws it and adds nothing.
 *
 * Server only (PDFKit, fonts read from disk).
 */
import { addCoverPage, applyHeadersAndFooters, SAFE_BOTTOM_Y } from './layout';
import { createPdfDocument, MARGINS } from './pdfKitFactory';
import { addKeyValueBlock, addParagraph, addSectionTitle, addSpacer, addSummaryMetrics } from './sections';
import { renderTable } from './table';
import type { ReportMeta, TableColumn } from './types';

export type ReportBlock =
    | { kind: 'pairs'; pairs: Array<[string, string]> }
    | { kind: 'text'; text: string }
    | { kind: 'metrics'; metrics: Array<{ label: string; value: string }> }
    | { kind: 'table'; columns: TableColumn[]; rows: Array<Record<string, string>> };

export interface ReportSection {
    title: string;
    blocks: ReportBlock[];
}

/** Room a table's header and one row need below the cursor; else it starts on a new page. */
const TABLE_START_ROOM = 60;

export async function renderSectionedReport(meta: ReportMeta, sections: readonly ReportSection[]): Promise<Buffer> {
    const doc = createPdfDocument(meta);
    const done = new Promise<Buffer>((resolve, reject) => {
        const chunks: Buffer[] = [];
        doc.on('data', (chunk: Buffer) => chunks.push(chunk));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
    });
    addCoverPage(doc, meta);
    doc.addPage();
    doc.y = MARGINS.top;
    for (const section of sections) {
        addSectionTitle(doc, section.title);
        for (const block of section.blocks) {
            if (block.kind === 'pairs') addKeyValueBlock(doc, block.pairs);
            else if (block.kind === 'text') addParagraph(doc, block.text);
            else if (block.kind === 'metrics') addSummaryMetrics(doc, block.metrics);
            else if (block.rows.length > 0) {
                if (doc.y + TABLE_START_ROOM > SAFE_BOTTOM_Y) {
                    doc.addPage();
                    doc.y = MARGINS.top;
                }
                doc.y = renderTable(doc, block.columns, block.rows, { startY: doc.y, wrapHeader: true }) + 10;
            }
        }
        addSpacer(doc, 8);
    }
    applyHeadersAndFooters(doc, meta);
    doc.end();
    return done;
}
