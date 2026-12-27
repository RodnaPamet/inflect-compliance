/**
 * What the PM module's PDFs draw their text with (Islestone modules A33d and A34j):
 * a completed checklist record's and an electrical design's documentation pack's,
 * over the Platform's PDF kit.
 *
 * **Every string is drawn as text.** Nothing here reads markup, Markdown or HTML; a
 * stored string is drawn after {@link pdfText} takes out control characters, so
 * planted markup reads as the characters it is.
 *
 * Server only (PDFKit).
 */
import { SAFE_BOTTOM_Y } from '@/lib/pdf/layout';
import { BRAND, CONTENT_WIDTH, FONT, MARGINS } from '@/lib/pdf/pdfKitFactory';

/** What these documents name themselves after (`ReportMeta.madeWith`); the module's name in every language. */
export const PDF_MADE_WITH = 'Islestone';

// C0 controls but the line feed, DEL, C1 controls, and the bidirectional
// embedding and override characters (a remark cannot reorder what follows it).
const CONTROL = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;

/** A stored string as it is drawn: control characters out, line breaks kept. */
export function pdfText(raw: string | null | undefined): string {
    return (raw ?? '').replace(/\r\n?/g, '\n').replace(CONTROL, '');
}

/** One line: line breaks made spaces as well. */
export function line(raw: string | null | undefined): string {
    return pdfText(raw).replace(/\n+/g, ' ').trim();
}

/** A new page when `height` does not fit above the footer. */
export function room(doc: PDFKit.PDFDocument, height: number): void {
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

export function say(doc: PDFKit.PDFDocument, text: string, { size = 9, colour = BRAND.navy, bold = false, indent = 0, link }: SayOptions = {}): void {
    room(doc, size * 2.4);
    doc.font(bold ? FONT.bold : FONT.regular)
        .fontSize(size)
        .fillColor(colour)
        .text(text, MARGINS.left + indent, doc.y, { width: CONTENT_WIDTH - indent, lineGap: 2, ...(link ? { link, underline: true } : {}) });
    doc.font(FONT.regular);
}

/** The finished document's bytes; it is ended here. */
export function pdfBytesOf(doc: PDFKit.PDFDocument): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        doc.on('data', (chunk: Buffer) => chunks.push(chunk));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
        // Ended only once the listeners are attached: PDFKit emits as soon as the document ends.
        doc.end();
    });
}
