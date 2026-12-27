/**
 * A CRM quote revision as a PDF (Inflect Business P06.3a), template
 * `crm-quote/1`, in English or Bulgarian.
 *
 * The document is built from the revision's canonical content
 * (`QuoteContentInput`, the shape its digest is made over) and nothing else:
 * no status, no live product, no setting read today. It prints the seller and
 * buyer as offered, the reference and revision, the issue date (the day the
 * revision was written) and the last valid day, every line as priced, the
 * VAT breakdown and totals, the price basis, the rounding rule, the content
 * digest on every page, and that it is not an invoice.
 *
 * Rendering is deterministic: the PDF's creation date is the revision's own
 * instant, every number is written by `./format` without `Intl`, and PDFKit
 * derives its file id and font subset tags from those inputs. So the same
 * revision renders the same bytes, which is what lets a stored offer's hash
 * be checked against a fresh render in tests.
 *
 * A revision that was never approved renders as a DRAFT: titled so, with a
 * banner and a watermark on every page. The caller stores only offers.
 *
 * Server only (PDFKit, fonts read from disk).
 */
import { ConflictError } from '@/lib/errors/types';
import { CRM_QUOTE_TEMPLATE_VERSION, type QuoteContentInput } from '@/lib/crm/quote-content';
import { BRAND, CONTENT_WIDTH, createPdfDocument, FONT, MARGINS, PAGE_HEIGHT, PAGE_WIDTH } from '@/lib/pdf/pdfKitFactory';
import { SAFE_BOTTOM_Y } from '@/lib/pdf/layout';
import { renderTable } from '@/lib/pdf/table';
import type { TableColumn } from '@/lib/pdf/types';
import {
    formatDay,
    formatDocumentAmount,
    formatPercent,
    formatQuantity,
    formatUnitPrice,
    utcDayOf,
    type QuoteDocumentLocale,
} from './format';
import { QUOTE_DOCUMENT_LABELS, type QuoteDocumentLabels } from './labels';

/** The templates this build renders. A revision naming another is refused, never rendered with a newer one. */
export const RENDERABLE_QUOTE_TEMPLATES: readonly string[] = [CRM_QUOTE_TEMPLATE_VERSION];

export interface QuoteDocumentInput {
    content: QuoteContentInput;
    /** The revision's stored content hash (the reader checks it before rendering). */
    contentHash: string;
    /** When the revision was written: its issue date and the PDF's creation date. */
    issuedAt: Date;
    locale: QuoteDocumentLocale;
    /** A revision never approved renders as a draft, which is not an offer. */
    draft: boolean;
}

/** Every string the document prints, in order of appearance. */
export interface QuoteDocumentModel {
    title: string;
    draftBanner: string | null;
    watermark: string | null;
    reference: string;
    issueDate: string;
    validUntil: string;
    seller: { heading: string; name: string; details: string[] };
    buyer: { heading: string; name: string; details: string[] };
    columns: TableColumn[];
    rows: Array<Record<string, string | undefined>>;
    taxBuckets: string[];
    totals: Array<{ label: string; amount: string; strong: boolean }>;
    notes: string[];
    notAnInvoice: string;
    digest: string;
}

function quoteRef(quoteNumber: number): string {
    return `Q-${String(quoteNumber).padStart(4, '0')}`;
}

function columnsOf(l: QuoteDocumentLabels): TableColumn[] {
    const fixed = [24, 136, 36, 38, 60, 48, 36];
    const rest = (CONTENT_WIDTH - fixed.reduce((a, b) => a + b, 0)) / 2;
    const c = l.columns;
    return [
        { key: 'position', header: c.position, width: fixed[0], align: 'right' },
        { key: 'description', header: c.description, width: fixed[1] },
        { key: 'quantity', header: c.quantity, width: fixed[2], align: 'right' },
        { key: 'unit', header: c.unit, width: fixed[3] },
        { key: 'unitPrice', header: c.unitPrice, width: fixed[4], align: 'right' },
        { key: 'discount', header: c.discount, width: fixed[5], align: 'right' },
        { key: 'vat', header: c.vat, width: fixed[6], align: 'right' },
        { key: 'net', header: c.net, width: rest, align: 'right' },
        { key: 'gross', header: c.gross, width: rest, align: 'right' },
    ];
}

/** The document's words and figures; pure, so tests read them without a PDF. */
export function buildQuoteDocumentModel(input: QuoteDocumentInput): QuoteDocumentModel {
    const { content: q, locale } = input;
    if (!RENDERABLE_QUOTE_TEMPLATES.includes(q.templateVersion)) {
        throw new ConflictError('This revision names a document template this build cannot render.', {
            reason: 'CRM_QUOTE_TEMPLATE_UNKNOWN',
            templateVersion: q.templateVersion,
        });
    }
    const l = QUOTE_DOCUMENT_LABELS[locale];
    const money = (minor: number) => formatDocumentAmount(minor, q.currency, locale);

    const sellerDetails = [
        q.seller.address,
        q.seller.companyNumber ? `${l.companyNumber}: ${q.seller.companyNumber}` : null,
        q.seller.vatNumber ? `${l.vatNumber}: ${q.seller.vatNumber}` : null,
        q.seller.contactEmail ? `${l.email}: ${q.seller.contactEmail}` : null,
        q.seller.contactPhone ? `${l.phone}: ${q.seller.contactPhone}` : null,
    ].filter((s): s is string => !!s);

    const buyerDetails = [
        ...q.buyer.identifiers.map((i) =>
            `${i.kind === 'VAT_NUMBER' ? l.vatNumber : l.companyNumber}${i.jurisdiction ? ` (${i.jurisdiction})` : ''}: ${i.value}`),
        q.buyer.contactName ? `${l.contactPerson}: ${q.buyer.contactName}` : null,
        q.buyer.billingAddress ? `${l.billingAddress}: ${q.buyer.billingAddress}` : null,
    ].filter((s): s is string => !!s);

    const rows = [...q.lines]
        .sort((a, b) => a.position - b.position)
        .map((line) => ({
            position: String(line.position),
            description: line.lineLabel,
            quantity: formatQuantity(line.quantity, locale),
            unit: line.unitLabel,
            unitPrice: formatUnitPrice(line.unitPrice, q.currency, locale),
            discount: line.discountBp > 0 ? formatPercent(line.discountBp, locale) : undefined,
            vat: formatPercent(line.taxRateBp, locale),
            net: money(line.netMinor),
            gross: money(line.grossMinor),
        }));

    return {
        title: input.draft ? l.draftTitle : l.title,
        draftBanner: input.draft ? l.draftBanner : null,
        watermark: input.draft ? l.draftWatermark : null,
        reference: l.reference(quoteRef(q.quoteNumber), q.revisionNumber),
        issueDate: `${l.issueDate}: ${formatDay(utcDayOf(input.issuedAt), locale)}`,
        validUntil: `${l.validUntil}: ${formatDay(q.validUntil, locale)}`,
        seller: { heading: l.seller, name: q.seller.legalName, details: sellerDetails },
        buyer: { heading: l.buyer, name: q.buyer.name, details: buyerDetails },
        columns: columnsOf(l),
        rows,
        taxBuckets: [...q.taxBreakdown]
            .sort((a, b) => a.taxRateBp - b.taxRateBp)
            .map((b) => l.vatBucket(formatPercent(b.taxRateBp, locale), money(b.netMinor), money(b.taxMinor))),
        totals: [
            { label: l.netTotal, amount: money(q.netMinor), strong: false },
            { label: l.vatTotal, amount: money(q.taxMinor), strong: false },
            { label: l.grossTotal, amount: money(q.grossMinor), strong: true },
        ],
        notes: [
            q.priceBasis === 'GROSS' ? l.priceBasisGross : l.priceBasisNet,
            l.validity(formatDay(q.validUntil, locale)),
            l.rounding(q.roundingRule),
        ],
        notAnInvoice: l.notAnInvoice,
        digest: l.digest(input.contentHash),
    };
}

/** Text drawn outside the flow (footer, watermark) carries a height so PDFKit never paginates on it. */
const STAMP_HEIGHT = 12;
const FOOTER_Y = PAGE_HEIGHT - 30;

function drawFooters(doc: PDFKit.PDFDocument, model: QuoteDocumentModel, labels: QuoteDocumentLabels): void {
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

/** Render a revision's PDF. Resolves to the bytes; the same input gives the same bytes. */
export async function renderQuoteDocument(input: QuoteDocumentInput): Promise<Buffer> {
    const model = buildQuoteDocumentModel(input);
    const labels = QUOTE_DOCUMENT_LABELS[input.locale];
    const doc = createPdfDocument({
        reportTitle: `${model.title} ${model.reference}`,
        reportSubtitle: model.seller.name,
        tenantName: model.seller.name,
        generatedAt: input.issuedAt.toISOString(),
        madeWith: null,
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
        if (y + height > SAFE_BOTTOM_Y) {
            doc.addPage();
            y = MARGINS.top;
        }
    };

    // ─── Header: seller on the left, title and dates on the right ───
    const leftWidth = 270;
    const rightX = left + 290;
    const rightWidth = CONTENT_WIDTH - 290;
    doc.font(FONT.bold).fontSize(12).fillColor(BRAND.navy).text(model.seller.name, left, y, { width: leftWidth });
    doc.font(FONT.regular).fontSize(8).fillColor(BRAND.slate);
    for (const line of model.seller.details) doc.text(line, left, doc.y + 1, { width: leftWidth });
    const leftBottom = doc.y;

    doc.font(FONT.bold).fontSize(18).fillColor(BRAND.navy).text(model.title, rightX, y, { width: rightWidth, align: 'right' });
    doc.font(FONT.regular).fontSize(9).fillColor(BRAND.navy)
        .text(model.reference, rightX, doc.y + 2, { width: rightWidth, align: 'right' });
    doc.fontSize(8).fillColor(BRAND.slate)
        .text(model.issueDate, rightX, doc.y + 4, { width: rightWidth, align: 'right' })
        .text(model.validUntil, rightX, doc.y + 1, { width: rightWidth, align: 'right' });
    y = Math.max(leftBottom, doc.y) + 14;

    if (model.draftBanner) {
        doc.font(FONT.bold).fontSize(10).fillColor(BRAND.red).text(model.draftBanner, left, y, { width: CONTENT_WIDTH });
        y = doc.y + 10;
    }

    // ─── Buyer ───
    doc.moveTo(left, y).lineTo(left + CONTENT_WIDTH, y).strokeColor(BRAND.medGray).lineWidth(0.5).stroke();
    y += 8;
    doc.font(FONT.regular).fontSize(7.5).fillColor(BRAND.slate).text(model.buyer.heading.toUpperCase(), left, y, { width: CONTENT_WIDTH });
    doc.font(FONT.bold).fontSize(11).fillColor(BRAND.navy).text(model.buyer.name, left, doc.y + 2, { width: CONTENT_WIDTH });
    doc.font(FONT.regular).fontSize(8).fillColor(BRAND.slate);
    for (const line of model.buyer.details) doc.text(line, left, doc.y + 1, { width: CONTENT_WIDTH });
    y = doc.y + 14;

    // ─── Lines ───
    y = renderTable(doc, model.columns, model.rows, { startY: y, fontSize: 7.5, rowPadding: 4 }) + 12;

    // ─── VAT breakdown and totals, right-aligned ───
    const boxWidth = 260;
    const boxX = left + CONTENT_WIDTH - boxWidth;
    doc.font(FONT.regular).fontSize(7.5);
    for (const bucket of model.taxBuckets) {
        const h = doc.heightOfString(bucket, { width: boxWidth });
        ensure(h + 2);
        doc.fillColor(BRAND.slate).text(bucket, boxX, y, { width: boxWidth, align: 'right' });
        y = doc.y + 2;
    }
    y += 4;
    for (const total of model.totals) {
        const size = total.strong ? 11 : 9;
        ensure(size + 8);
        if (total.strong) {
            doc.moveTo(boxX, y).lineTo(boxX + boxWidth, y).strokeColor(BRAND.navy).lineWidth(0.75).stroke();
            y += 4;
        }
        doc.font(total.strong ? FONT.bold : FONT.regular).fontSize(size).fillColor(BRAND.navy);
        doc.text(total.label, boxX, y, { width: boxWidth * 0.55, lineBreak: false, height: size + 4 });
        doc.text(total.amount, boxX + boxWidth * 0.55, y, { width: boxWidth * 0.45, align: 'right', lineBreak: false, height: size + 4 });
        y += size + 6;
    }
    y += 12;

    // ─── Terms ───
    doc.font(FONT.regular).fontSize(8).fillColor(BRAND.slate);
    for (const note of model.notes) {
        const h = doc.heightOfString(note, { width: CONTENT_WIDTH });
        ensure(h + 3);
        doc.text(note, left, y, { width: CONTENT_WIDTH });
        y = doc.y + 3;
    }
    doc.font(FONT.bold).fontSize(8.5).fillColor(BRAND.navy);
    ensure(14);
    doc.text(model.notAnInvoice, left, y + 4, { width: CONTENT_WIDTH });

    drawFooters(doc, model, labels);
    doc.end();
    return done;
}
