/**
 * A filed status report as a PDF (Islestone module 7.4b), drawn with the
 * Platform's PDF kit as a completed checklist record's is
 * (`src/lib/pm/checklists/record-pdf.ts`): its cover, header, footer and font
 * (Noto Sans, Cyrillic included), in the language of the person who asks.
 *
 * Its times are of the zone its days are of, which the report froze with its figures,
 * the cover's and the header's among them, and it names that zone.
 *
 * After the cover: what the report is of, when its figures were read, who filed it
 * and its content hash in full, then the sections as the page shows them
 * (`report-document.ts`). One link leaves the document: the report's own page. Every
 * string is drawn as text (`src/lib/pm/pdf-draw.ts`), and a person's text is never
 * cut to fit.
 *
 * Server only (PDFKit, fonts read from disk).
 */
import type { WorkspaceTranslator } from '@/lib/i18n/workspace-text';
import { addCoverPage, applyHeadersAndFooters } from '@/lib/pdf/layout';
import { BRAND, createPdfDocument, MARGINS } from '@/lib/pdf/pdfKitFactory';
import { addKeyValueBlock, addSectionTitle, addSpacer, addSummaryMetrics } from '@/lib/pdf/sections';
import type { ReportMeta } from '@/lib/pdf/types';
import { reportDates, type ReportWording } from '@/lib/pdf/wording';
import { line, PDF_MADE_WITH, pdfBytesOf, pdfText, room, say } from '@/lib/pm/pdf-draw';
import { dateFormattersFor } from '@inflect/ui/lib/format-date';

import { draftedText, reportDocument, type ReportBlock } from './report-document';
import type { StatusReportData } from './report-types';
import type { StatusItem } from './types';

/** Where this document's words live, the Status page's among them; the kit's are `workspaceText.reports`. */
export const STATUS_REPORT_PDF_NAMESPACE = 'modules.pm';

export interface StatusReportPdfInput {
    report: StatusReportData;
    workspaceName: string;
    /** The report's page, absolute. */
    link: string;
    generatedAt: Date;
    /** The kit's wording and the reader's language. */
    wording: ReportWording;
    /** This document's words, over `STATUS_REPORT_PDF_NAMESPACE`. */
    words: WorkspaceTranslator;
}

/** A name on the cover, which has room for two lines of it. */
const short = (text: string) => (text.length > 110 ? `${text.slice(0, 110)}…` : text);
const itemText = (item: StatusItem) => `${item.key} ${line(item.title)}`.trim();
const READING_COLOUR = { raised: BRAND.red, clear: BRAND.green, unknown: BRAND.slate } as const;

function drawBlock(doc: PDFKit.PDFDocument, block: ReportBlock): void {
    if (block.title) {
        room(doc, 48);
        say(doc, block.title, { size: 10, bold: true });
        if (block.reading) say(doc, block.reading.label, { size: 8, bold: true, colour: READING_COLOUR[block.reading.state] });
    }
    for (const sentence of block.says) say(doc, sentence, { colour: BRAND.slate });
    for (const { item, note, beside } of block.lines) {
        room(doc, 30);
        say(doc, itemText(item), { indent: 12 });
        if (note) say(doc, note, { size: 8, colour: BRAND.slate, indent: 12 });
        if (beside) {
            say(doc, beside.label, { size: 8, colour: BRAND.slate, indent: 20 });
            for (const text of [...beside.items.map(itemText), ...beside.more]) say(doc, text, { size: 8, indent: 28 });
        }
        addSpacer(doc, 3);
    }
    if (block.more) say(doc, block.more, { size: 8, colour: BRAND.slate, indent: 12 });
    addSpacer(doc, 6);
}

/** The whole report as a PDF's bytes. */
export function renderStatusReportPdf({ report, workspaceName, link, generatedAt, wording, words }: StatusReportPdfInput): Promise<Buffer> {
    const t = (key: string, values?: Record<string, string | number>) => words(`statusReports.${key}`, values);
    const { formatDate, formatDateRange } = dateFormattersFor(wording.locale);
    const { project, period } = report.facts;
    const when = (iso: string | null) => (iso ? reportDates(wording, period.timeZone).dateTime(iso) : '');
    const dates = formatDateRange(report.period.from, report.period.to);
    const name = line(report.name);

    const meta: ReportMeta = {
        wording,
        madeWith: PDF_MADE_WITH,
        tenantName: line(workspaceName),
        reportTitle: t('report.kind'),
        reportSubtitle: short(`${line(project.name)}: ${name}, ${dates}`),
        generatedAt: generatedAt.toISOString(),
        timeZone: period.timeZone,
        ...(report.contentHash ? { contentHash: report.contentHash } : {}),
    };
    const doc = createPdfDocument(meta);
    addCoverPage(doc, meta);

    doc.addPage();
    doc.y = MARGINS.top;
    addSectionTitle(doc, t('report.about'));
    const pairs: Array<[string, string]> = [
        [t('report.name'), name],
        [t('report.project'), `${project.key} ${line(project.name)}`],
        [t('report.period'), dates],
        [t('report.figuresRead'), when(report.factsReadAt)],
        [t('report.filed'), t('report.byOn', { name: line(report.filedBy) || t('formerMember'), when: when(report.filedAt) })],
    ];
    const drafted = draftedText(report.sections, t);
    if (drafted) pairs.push([t('report.aiText'), drafted]);
    if (report.corrects) pairs.push([t('report.revision'), t('report.correctsRevision', { revision: report.revision, corrected: report.corrects.revision })]);
    pairs.push([t('report.contentHash'), report.contentHash ?? '']);
    pairs.push([t('report.times'), t('report.timesIn', { zone: period.timeZone })]);
    addKeyValueBlock(doc, pairs);
    if (report.state === 'REPLACED') say(doc, t('report.replacedPdf'), { bold: true, colour: BRAND.red });
    if (period.asOf < period.to) say(doc, t('report.partial', { date: formatDate(period.asOf) }), { colour: BRAND.slate });
    say(doc, t('report.link'), { colour: BRAND.purple, link });
    addSpacer(doc, 10);

    for (const section of reportDocument(report.sections, report.facts, words, (ymd) => formatDate(ymd))) {
        room(doc, 80);
        addSectionTitle(doc, section.count === undefined ? section.title : `${section.title} (${section.count})`);
        if (section.text) {
            say(doc, pdfText(section.text), { size: 10 });
            if (section.drafted) say(doc, section.drafted, { size: 8, colour: BRAND.slate });
            addSpacer(doc, 6);
        } else if (section.blocks.length === 0) {
            say(doc, t('report.nothingWritten'), { colour: BRAND.slate });
        }
        if (section.figures.length > 0) addSummaryMetrics(doc, section.figures.map(({ label, value }) => ({ label, value })));
        for (const block of section.blocks) drawBlock(doc, block);
        addSpacer(doc, 8);
    }

    applyHeadersAndFooters(doc, meta);
    return pdfBytesOf(doc);
}
