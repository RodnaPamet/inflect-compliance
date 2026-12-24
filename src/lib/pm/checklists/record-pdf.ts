/**
 * A completed checklist record as a PDF (Islestone module A33d; Islestone's
 * `src/lib/pdf/checklist-record-document.ts`, sub-phase 4.5c, same licensor; its
 * owner decision 474 and ADR 0018), drawn with the Platform's PDF kit: its cover,
 * header, footer and font (Noto Sans, Cyrillic included), its section titles and
 * its dates in UTC, in the language of the person who asks.
 *
 * After the cover: the record's own block with its content hash in full, then each
 * section with its sign-off and each check with its result, remark, recorder, work
 * item and evidence, then "Removed in later versions". One link leaves the
 * document: the record's own page.
 *
 * **Every string is drawn as text.** Nothing here reads markup, Markdown or HTML; a
 * stored string is drawn after {@link pdfText} takes out control characters, so
 * planted markup reads as the characters it is. A remark is never cut to fit: it
 * flows onto the next page.
 *
 * **Evidence** (A32f) is each file's name, size, state and SHA-256 below the remark.
 * The filed PDF, drawn in the worker, also draws the pictures it is given; the one a
 * person downloads names them.
 *
 * Server only (PDFKit, fonts read from disk).
 */
import { addCoverPage, applyHeadersAndFooters, SAFE_BOTTOM_Y } from '@/lib/pdf/layout';
import { BRAND, CONTENT_WIDTH, createPdfDocument, FONT, MARGINS } from '@/lib/pdf/pdfKitFactory';
import { addKeyValueBlock, addSectionTitle, addSpacer, addSummaryMetrics } from '@/lib/pdf/sections';
import type { ReportMeta } from '@/lib/pdf/types';
import { reportDates, type ReportWording } from '@/lib/pdf/wording';
import type { WorkspaceTranslator } from '@/lib/i18n/workspace-text';
import { formatBytes } from '@/lib/format-bytes';

import type { CheckResultValueName, ChecklistRecordData, ChecklistRecordItemRef } from './record-types';

/** Where this document's own words live; the kit's are `workspaceText.reports`. */
export const RECORD_PDF_NAMESPACE = 'modules.pm.checklists.pdf';

/** The most pictures one PDF draws (Islestone's decision 474); the rest are named. */
export const PDF_IMAGES_MAX = 60;
/** The tallest a picture is drawn, in points. */
const IMAGE_MAX_HEIGHT = 220;

/** One evidence file as the PDF names it. */
export interface PdfEvidenceFile {
    id: string;
    name: string;
    bytes: number;
    sha256: string | null;
    state: 'available' | 'allowed' | 'checking' | 'quarantined' | 'unchecked';
    /** A picture past `PDF_IMAGES_MAX`: the PDF says why it is not drawn. */
    imageOmitted?: boolean;
}

/** One picture ready to draw: JPEG or PNG bytes and their size in pixels. */
export interface PdfImage {
    data: Buffer;
    width: number;
    height: number;
}

export interface ChecklistRecordPdfInput {
    record: ChecklistRecordData;
    workspaceName: string;
    /** The record's page, absolute. */
    link: string;
    generatedAt: Date;
    /** The kit's wording and the reader's language. */
    wording: ReportWording;
    /** This document's own words, over `RECORD_PDF_NAMESPACE`. */
    words: WorkspaceTranslator;
    /** Each result's evidence, by the result's id; none while the deployment attaches no files. */
    evidence?: ReadonlyMap<string, readonly PdfEvidenceFile[]>;
    /** The pictures to draw, by the evidence file's id (the filed PDF's). */
    images?: ReadonlyMap<string, PdfImage>;
}

// C0 controls but the line feed, DEL, C1 controls, and the bidirectional
// embedding and override characters (a remark cannot reorder what follows it).
const CONTROL = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;

/** A stored string as it is drawn: control characters out, line breaks kept. */
export function pdfText(raw: string | null | undefined): string {
    return (raw ?? '').replace(/\r\n?/g, '\n').replace(CONTROL, '');
}

/** One line: line breaks made spaces as well. */
function line(raw: string | null | undefined): string {
    return pdfText(raw).replace(/\n+/g, ' ').trim();
}

/** A name on the cover, which has room for two lines of it. */
function short(text: string): string {
    return text.length > 110 ? `${text.slice(0, 110)}…` : text;
}

const VALUE_COLOUR: Record<CheckResultValueName, string> = { PASSED: BRAND.green, FAILED: BRAND.red, NOT_APPLICABLE: BRAND.slate };

/** A new page when `height` does not fit above the footer. */
function room(doc: PDFKit.PDFDocument, height: number): void {
    if (doc.y + height <= SAFE_BOTTOM_Y) return;
    doc.addPage();
    doc.y = MARGINS.top;
}

interface SayOptions {
    size?: number;
    colour?: string;
    bold?: boolean;
    indent?: number;
    link?: string;
}

function say(doc: PDFKit.PDFDocument, text: string, { size = 9, colour = BRAND.navy, bold = false, indent = 0, link }: SayOptions = {}): void {
    room(doc, size * 2.4);
    doc.font(bold ? FONT.bold : FONT.regular)
        .fontSize(size)
        .fillColor(colour)
        .text(text, MARGINS.left + indent, doc.y, { width: CONTENT_WIDTH - indent, lineGap: 2, ...(link ? { link, underline: true } : {}) });
    doc.font(FONT.regular);
}

/** One picture below its file's line, scaled to fit and never enlarged past its own pixels. */
function picture(doc: PDFKit.PDFDocument, image: PdfImage, indent: number): void {
    const scale = Math.min((CONTENT_WIDTH - indent) / image.width, IMAGE_MAX_HEIGHT / image.height, 1);
    const height = image.height * scale;
    room(doc, height + 10);
    const y = doc.y + 2;
    doc.image(image.data, MARGINS.left + indent, y, { width: image.width * scale, height });
    doc.x = MARGINS.left;
    doc.y = y + height + 6;
}

/** Draw the whole record; the document is not ended yet. */
function drawChecklistRecordPdf({ record, workspaceName, link, generatedAt, wording, words: t, evidence, images }: ChecklistRecordPdfInput): PDFKit.PDFDocument {
    const when = (iso: string | null) => (iso ? reportDates(wording).dateTime(iso) : '');
    const nameOf = (userId: string | null) => line((userId && record.people[userId]) || t('formerMember'));
    const itemOf = (ref: ChecklistRecordItemRef) => (ref.key ? `${ref.key} ${line(ref.title)}`.trim() : t('workItemGone'));
    const evidenceOf = (resultId: string) => {
        const files = evidence?.get(resultId) ?? [];
        if (files.length === 0) return;
        say(doc, t('evidence'), { size: 8, bold: true, colour: BRAND.slate, indent: 12 });
        for (const f of files) {
            say(doc, t('fileLine', { name: line(f.name), size: formatBytes(f.bytes, wording.locale), state: t(`fileState.${f.state}`) }), { size: 8, indent: 20 });
            if (f.sha256) say(doc, t('sha256', { hash: f.sha256 }), { size: 6.5, colour: BRAND.slate, indent: 20 });
            const image = images?.get(f.id);
            if (image) picture(doc, image, 20);
            else if (f.imageOmitted) say(doc, t('imageOmitted', { max: PDF_IMAGES_MAX }), { size: 7, colour: BRAND.slate, indent: 20 });
        }
    };
    const checklist = line(record.checklistName);
    const recordName = line(record.name);

    const meta: ReportMeta = {
        wording,
        tenantName: line(workspaceName),
        reportTitle: t('heading'),
        reportSubtitle: short(recordName ? `${checklist}: ${recordName}` : checklist),
        generatedAt: generatedAt.toISOString(),
        ...(record.contentHash ? { contentHash: record.contentHash } : {}),
    };
    const doc = createPdfDocument(meta);
    addCoverPage(doc, meta);

    doc.addPage();
    doc.y = MARGINS.top;
    addSectionTitle(doc, t('about'));
    const pairs: Array<[string, string]> = [[t('checklist'), `${checklist} · ${t('version', { number: record.versionNumber })}`]];
    if (recordName) pairs.push([t('recordName'), recordName]);
    pairs.push([t('project'), line(record.project.name)]);
    if (record.workItem) pairs.push([t('workItem'), itemOf(record.workItem)]);
    pairs.push([t('started'), t('byOn', { name: nameOf(record.startedByUserId), when: when(record.startedAt) })]);
    pairs.push([t('completed'), t('byOn', { name: nameOf(record.completedByUserId), when: when(record.completedAt) })]);
    pairs.push([t('contentHash'), record.contentHash ?? '']);
    pairs.push([t('times'), t('timesUtc')]);
    addKeyValueBlock(doc, pairs);
    addSummaryMetrics(doc, [
        { label: t('counts.checks'), value: record.counts.checks },
        { label: t('counts.passed'), value: record.counts.passed },
        { label: t('counts.failed'), value: record.counts.failed },
        { label: t('counts.notApplicable'), value: record.counts.notApplicable },
        { label: t('counts.itemsOpened'), value: record.sections.flatMap((s) => s.checks).filter((c) => c.result?.workItemOpenedHere).length },
    ]);
    say(doc, t('link'), { colour: BRAND.purple, link });
    addSpacer(doc, 10);

    record.sections.forEach((section, si) => {
        room(doc, 90);
        addSectionTitle(doc, t('sectionTitle', { position: si + 1, title: line(section.title) }));
        const signOff = section.signOff;
        if (signOff?.signedAt) {
            say(doc, t('signedBy', { name: nameOf(signOff.signedByUserId), when: when(signOff.signedAt) }), { size: 8, bold: true });
            if (signOff.resultsHash) say(doc, t('resultsHash', { hash: signOff.resultsHash }), { size: 6.5, colour: BRAND.slate });
            addSpacer(doc, 4);
        }
        section.checks.forEach((check, ci) => {
            const result = check.result;
            if (!result) return;
            room(doc, 56);
            say(doc, t('checkTitle', { position: ci + 1, title: line(check.title) }), { size: 10, bold: true });
            say(doc, t(`value.${result.value}`), { bold: true, colour: VALUE_COLOUR[result.value], indent: 12 });
            say(doc, t('recordedBy', { name: nameOf(result.recordedByUserId), when: when(result.recordedAt) }), { size: 8, colour: BRAND.slate, indent: 12 });
            if (result.remark) {
                say(doc, t('remark'), { size: 8, bold: true, colour: BRAND.slate, indent: 12 });
                say(doc, pdfText(result.remark), { indent: 20 });
            }
            if (result.workItem) {
                const opened = result.workItemOpenedHere ? ` (${t('openedHere')})` : '';
                say(doc, `${t('workItemOfResult')}: ${itemOf(result.workItem)}${opened}`, { size: 8, indent: 12 });
            }
            evidenceOf(result.id);
            addSpacer(doc, 6);
        });
        addSpacer(doc, 8);
    });

    if (record.removed.length > 0) {
        room(doc, 90);
        addSectionTitle(doc, t('removedTitle'));
        say(doc, t('removedIntro'), { size: 8, colour: BRAND.slate });
        addSpacer(doc, 4);
        for (const r of record.removed) {
            room(doc, 44);
            say(doc, `${line(r.sectionTitle)} › ${line(r.checkTitle)}`, { bold: true });
            say(doc, `${t(`value.${r.value}`)} · ${t('removedIn', { number: r.removedInVersionNumber })}`, { size: 8, colour: VALUE_COLOUR[r.value], indent: 12 });
            say(doc, t('recordedBy', { name: nameOf(r.recordedByUserId), when: when(r.recordedAt) }), { size: 8, colour: BRAND.slate, indent: 12 });
            if (r.remark) say(doc, pdfText(r.remark), { indent: 20 });
            evidenceOf(r.id);
            addSpacer(doc, 6);
        }
    }

    applyHeadersAndFooters(doc, meta);
    return doc;
}

/** The whole record as a PDF's bytes. */
export function renderChecklistRecordPdf(input: ChecklistRecordPdfInput): Promise<Buffer> {
    const doc = drawChecklistRecordPdf(input);
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        doc.on('data', (chunk: Buffer) => chunks.push(chunk));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
        // Ended only once the listeners are attached: PDFKit emits as soon as the document ends.
        doc.end();
    });
}
