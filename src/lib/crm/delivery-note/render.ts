/**
 * A delivery note as a PDF (Inflect Business P10.3), layout
 * `crm-delivery-note/1`, in English or Bulgarian.
 *
 * The document is built from `DeliveryNoteContent` and nothing else: the
 * supplier and customer as the accepted revision names them, the order and
 * the references frozen on it, the delivery date and reference the stock
 * provider reported, the address it went to, every delivered line with its
 * quantity and unit (and its warehouse and lot where the template shows
 * them), the template's controlled fields as filled, its closing line, two
 * signature boxes, the content digest on every page, and that it is not an
 * invoice. No price is printed.
 *
 * Rendering is deterministic: the PDF's creation date is the note's issue
 * instant, every figure is written by the quote document's `format` helpers
 * without `Intl`, so the same note renders the same bytes.
 *
 * A preview renders as a DRAFT: titled so, unnumbered, with a banner and a
 * watermark on every page. Only an issued note is stored.
 *
 * Server only (PDFKit, fonts read from disk).
 */
import { ConflictError } from '@/lib/errors/types';
import { BRAND, CONTENT_WIDTH, createPdfDocument, FONT, MARGINS, PAGE_HEIGHT, PAGE_WIDTH } from '@/lib/pdf/pdfKitFactory';
import { SAFE_BOTTOM_Y } from '@/lib/pdf/layout';
import { renderTable } from '@/lib/pdf/table';
import type { TableColumn } from '@/lib/pdf/types';
import { formatDay, formatDecimalText, formatQuantity } from '@/lib/crm/quote-document/format';
import { DELIVERY_NOTE_LAYOUT, type DeliveryFieldDefinition } from './fields';
import { deliveryNoteRef, orderRefOf, type DeliveryNoteContent, type DeliveryNoteLocale, type DeliveryNoteParty } from './content';
import { DELIVERY_NOTE_LABELS, type DeliveryNoteLabels } from './labels';

/** The layouts this build renders. A note naming another is refused, never rendered with a newer one. */
export const RENDERABLE_DELIVERY_NOTE_LAYOUTS: readonly string[] = [DELIVERY_NOTE_LAYOUT];

export interface DeliveryNoteDocumentInput {
    content: DeliveryNoteContent;
    /** The note's content hash (the reader checks it before rendering). */
    contentHash: string;
    /** When it was issued (a preview: when it was asked for): the PDF's creation date. */
    issuedAt: Date;
    /** A preview renders as a draft, which is not a delivery note. */
    draft: boolean;
}

/** Every string the document prints, in order of appearance. */
export interface DeliveryNoteDocumentModel {
    title: string;
    draftBanner: string | null;
    watermark: string | null;
    reference: string;
    deliveryDate: string;
    orderLines: string[];
    seller: { heading: string; name: string; details: string[] };
    buyer: { heading: string; name: string; details: string[] };
    deliverTo: { heading: string; address: string };
    columns: TableColumn[];
    rows: Array<Record<string, string | undefined>>;
    detailsHeading: string | null;
    details: string[];
    closingLine: string | null;
    signatures: { handedOverBy: string; receivedBy: string; hint: string };
    notAnInvoice: string;
    template: string;
    digest: string;
}

function partyDetails(p: DeliveryNoteParty, l: DeliveryNoteLabels): string[] {
    return p.details.map((d) => {
        if (d.kind === 'COMPANY_NUMBER') return `${l.companyNumber}: ${d.value}`;
        if (d.kind === 'VAT_NUMBER') return `${l.vatNumber}: ${d.value}`;
        return d.value;
    });
}

function columnsOf(l: DeliveryNoteLabels, showWarehouse: boolean, showLot: boolean): TableColumn[] {
    const fixed: TableColumn[] = [
        { key: 'quantity', header: l.columns.quantity, width: 50, align: 'right' },
        { key: 'unit', header: l.columns.unit, width: 50 },
    ];
    if (showWarehouse) fixed.push({ key: 'warehouse', header: l.columns.warehouse, width: 70 });
    if (showLot) fixed.push({ key: 'lot', header: l.columns.lot, width: 70 });
    const position: TableColumn = { key: 'position', header: l.columns.position, width: 24, align: 'right' };
    const used = 24 + fixed.reduce((sum, c) => sum + c.width, 0);
    return [position, { key: 'description', header: l.columns.description, width: CONTENT_WIDTH - used }, ...fixed];
}

function fieldValueText(f: DeliveryFieldDefinition, value: string, locale: DeliveryNoteLocale): string {
    switch (f.kind) {
        case 'NUMBER':
            return formatDecimalText(value, locale);
        case 'DATE':
            return formatDay(value, locale);
        case 'CHOICE': {
            const choice = (f.choices ?? []).find((c) => c.value === value);
            if (!choice) return value;
            return locale === 'bg' ? choice.labelBg : choice.labelEn;
        }
        default:
            return value;
    }
}

/** The document's words and figures; pure, so tests read them without a PDF. */
export function buildDeliveryNoteDocumentModel(input: DeliveryNoteDocumentInput): DeliveryNoteDocumentModel {
    const { content: c } = input;
    if (!RENDERABLE_DELIVERY_NOTE_LAYOUTS.includes(c.layout)) {
        throw new ConflictError('This note names a document layout this build cannot render.', {
            reason: 'CRM_DELIVERY_NOTE_LAYOUT_UNKNOWN',
            layout: c.layout,
        });
    }
    const locale = c.locale;
    const l = DELIVERY_NOTE_LABELS[locale];
    const t = c.template;

    const orderLines = [
        `${l.order}: ${orderRefOf(c.orderNumber)}`,
        c.customerReference ? `${l.customerReference}: ${c.customerReference}` : null,
        c.shopReference ? `${l.shopReference}: ${c.shopReference}` : null,
        c.deliveryReference ? `${l.deliveryReference}: ${c.deliveryReference}` : null,
    ].filter((s): s is string => !!s);

    const rows = [...c.lines]
        .sort((a, b) => a.position - b.position)
        .map((line) => ({
            position: String(line.position),
            description: line.description,
            quantity: formatQuantity(line.quantity, locale),
            unit: line.unit,
            warehouse: t.showWarehouse ? line.warehouseCode : undefined,
            lot: t.showLot ? (line.lotCode ?? '') : undefined,
        }));

    const details = t.fields
        .filter((f) => c.values[f.key] !== undefined)
        .map((f) => `${locale === 'bg' ? f.labelBg : f.labelEn}: ${fieldValueText(f, c.values[f.key], locale)}`);

    const draft = input.draft || c.noteNumber === null;
    return {
        title: draft ? l.draftTitle : l.title,
        draftBanner: draft ? l.draftBanner : null,
        watermark: draft ? l.draftWatermark : null,
        reference: c.noteNumber === null ? l.unnumbered : deliveryNoteRef(c.noteNumber),
        deliveryDate: `${l.deliveryDate}: ${formatDay(c.deliveredOn, locale)}`,
        orderLines,
        seller: { heading: l.seller, name: c.seller.name, details: partyDetails(c.seller, l) },
        buyer: { heading: l.buyer, name: c.buyer.name, details: partyDetails(c.buyer, l) },
        deliverTo: { heading: l.deliverTo, address: c.deliverToAddress },
        columns: columnsOf(l, t.showWarehouse, t.showLot),
        rows,
        detailsHeading: details.length > 0 ? l.details : null,
        details,
        closingLine: locale === 'bg' ? t.closingLineBg : t.closingLineEn,
        signatures: { handedOverBy: l.handedOverBy, receivedBy: l.receivedBy, hint: l.signatureHint },
        notAnInvoice: l.notAnInvoice,
        template: l.template(t.templateLabel, t.versionNumber),
        digest: l.digest(input.contentHash),
    };
}

/** Text drawn outside the flow (footer, watermark) carries a height so PDFKit never paginates on it. */
const STAMP_HEIGHT = 12;
const FOOTER_Y = PAGE_HEIGHT - 30;

function drawFooters(doc: PDFKit.PDFDocument, model: DeliveryNoteDocumentModel, labels: DeliveryNoteLabels): void {
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
        doc.switchToPage(i);
        doc.save();
        if (model.watermark) {
            doc.font(FONT.bold).fontSize(72).fillColor(BRAND.red).opacity(0.08);
            const w = doc.widthOfString(model.watermark);
            doc.translate(PAGE_WIDTH / 2, PAGE_HEIGHT / 2).rotate(-35, { origin: [0, 0] })
                .text(model.watermark, -w / 2, -36, { lineBreak: false, height: 90 });
            doc.restore();
            doc.save();
            doc.opacity(1);
        }
        doc.moveTo(MARGINS.left, FOOTER_Y - 6).lineTo(PAGE_WIDTH - MARGINS.right, FOOTER_Y - 6)
            .strokeColor(BRAND.medGray).lineWidth(0.5).stroke();
        doc.font(FONT.regular).fontSize(6.5).fillColor(BRAND.slate)
            .text(model.digest, MARGINS.left, FOOTER_Y, { lineBreak: false, height: STAMP_HEIGHT });
        doc.text(labels.page(i - range.start + 1, range.count), PAGE_WIDTH - MARGINS.right - 90, FOOTER_Y, {
            width: 90, align: 'right', lineBreak: false, height: STAMP_HEIGHT,
        });
        doc.restore();
    }
}

/** Render a note's PDF. Resolves to the bytes; the same input gives the same bytes. */
export async function renderDeliveryNoteDocument(input: DeliveryNoteDocumentInput): Promise<Buffer> {
    const model = buildDeliveryNoteDocumentModel(input);
    const labels = DELIVERY_NOTE_LABELS[input.content.locale];
    const doc = createPdfDocument({
        reportTitle: `${model.title} ${model.reference}`,
        reportSubtitle: model.seller.name,
        tenantName: model.seller.name,
        generatedAt: input.issuedAt.toISOString(),
        madeWith: null,
    });
    const chunks: Buffer[] = [];
    const done = new Promise<Buffer>((resolve, reject) => {
        doc.on('data', (chunk: Buffer) => chunks.push(chunk));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
    });

    const left = MARGINS.left;
    let y = MARGINS.top;
    const ensure = (height: number) => {
        if (y + height > SAFE_BOTTOM_Y) {
            doc.addPage();
            y = MARGINS.top;
        }
    };

    // ─── Header: supplier on the left, title, number and dates on the right ───
    const leftWidth = 270;
    const rightX = left + 290;
    const rightWidth = CONTENT_WIDTH - 290;
    doc.font(FONT.bold).fontSize(12).fillColor(BRAND.navy).text(model.seller.name, left, y, { width: leftWidth });
    doc.font(FONT.regular).fontSize(8).fillColor(BRAND.slate);
    for (const line of model.seller.details) doc.text(line, left, doc.y + 1, { width: leftWidth });
    const leftBottom = doc.y;

    doc.font(FONT.bold).fontSize(16).fillColor(BRAND.navy).text(model.title, rightX, y, { width: rightWidth, align: 'right' });
    doc.font(FONT.regular).fontSize(9).fillColor(BRAND.navy)
        .text(model.reference, rightX, doc.y + 2, { width: rightWidth, align: 'right' });
    doc.fontSize(8).fillColor(BRAND.slate).text(model.deliveryDate, rightX, doc.y + 4, { width: rightWidth, align: 'right' });
    for (const line of model.orderLines) doc.text(line, rightX, doc.y + 1, { width: rightWidth, align: 'right' });
    y = Math.max(leftBottom, doc.y) + 14;

    if (model.draftBanner) {
        doc.font(FONT.bold).fontSize(10).fillColor(BRAND.red).text(model.draftBanner, left, y, { width: CONTENT_WIDTH });
        y = doc.y + 10;
    }

    // ─── Customer and delivery address side by side ───
    doc.moveTo(left, y).lineTo(left + CONTENT_WIDTH, y).strokeColor(BRAND.medGray).lineWidth(0.5).stroke();
    y += 8;
    const half = (CONTENT_WIDTH - 20) / 2;
    const blockTop = y;
    doc.font(FONT.regular).fontSize(7.5).fillColor(BRAND.slate).text(model.buyer.heading.toUpperCase(), left, y, { width: half });
    doc.font(FONT.bold).fontSize(11).fillColor(BRAND.navy).text(model.buyer.name, left, doc.y + 2, { width: half });
    doc.font(FONT.regular).fontSize(8).fillColor(BRAND.slate);
    for (const line of model.buyer.details) doc.text(line, left, doc.y + 1, { width: half });
    const buyerBottom = doc.y;
    const toX = left + half + 20;
    doc.font(FONT.regular).fontSize(7.5).fillColor(BRAND.slate).text(model.deliverTo.heading.toUpperCase(), toX, blockTop, { width: half });
    doc.font(FONT.regular).fontSize(9).fillColor(BRAND.navy).text(model.deliverTo.address, toX, doc.y + 2, { width: half });
    y = Math.max(buyerBottom, doc.y) + 14;

    // ─── Lines ───
    y = renderTable(doc, model.columns, model.rows, { startY: y, fontSize: 7.5, rowPadding: 4 }) + 12;

    // ─── The template's fields, as filled ───
    if (model.detailsHeading) {
        ensure(24);
        doc.font(FONT.regular).fontSize(7.5).fillColor(BRAND.slate).text(model.detailsHeading.toUpperCase(), left, y, { width: CONTENT_WIDTH });
        y = doc.y + 3;
        doc.font(FONT.regular).fontSize(8.5).fillColor(BRAND.navy);
        for (const line of model.details) {
            const h = doc.heightOfString(line, { width: CONTENT_WIDTH });
            ensure(h + 2);
            doc.text(line, left, y, { width: CONTENT_WIDTH });
            y = doc.y + 2;
        }
        y += 10;
    }

    if (model.closingLine) {
        doc.font(FONT.regular).fontSize(8).fillColor(BRAND.slate);
        const h = doc.heightOfString(model.closingLine, { width: CONTENT_WIDTH });
        ensure(h + 4);
        doc.text(model.closingLine, left, y, { width: CONTENT_WIDTH });
        y = doc.y + 12;
    }

    // ─── Signatures ───
    ensure(60);
    const boxWidth = (CONTENT_WIDTH - 40) / 2;
    for (const [i, heading] of [model.signatures.handedOverBy, model.signatures.receivedBy].entries()) {
        const x = left + i * (boxWidth + 40);
        doc.font(FONT.bold).fontSize(8.5).fillColor(BRAND.navy).text(heading, x, y, { width: boxWidth, lineBreak: false, height: 12 });
        doc.moveTo(x, y + 36).lineTo(x + boxWidth, y + 36).strokeColor(BRAND.medGray).lineWidth(0.5).stroke();
        doc.font(FONT.regular).fontSize(7).fillColor(BRAND.slate)
            .text(model.signatures.hint, x, y + 40, { width: boxWidth, lineBreak: false, height: 10 });
    }
    y += 62;

    doc.font(FONT.regular).fontSize(7.5).fillColor(BRAND.slate);
    ensure(24);
    doc.text(model.template, left, y, { width: CONTENT_WIDTH });
    doc.font(FONT.bold).fontSize(8.5).fillColor(BRAND.navy).text(model.notAnInvoice, left, doc.y + 4, { width: CONTENT_WIDTH });

    drawFooters(doc, model, labels);
    doc.end();
    return done;
}
