/**
 * Every report draws with an embedded Unicode font (#5996).
 *
 * PDFKit's built-in Helvetica carries only the WinAnsi code page, so Cyrillic
 * came out as garbage: a Bulgarian policy a workspace wrote itself was
 * unreadable in its own PDF export. `createPdfDocument` registers Noto Sans
 * and selects it before anything is drawn.
 */
import { createPdfDocument, FONT } from '@/lib/pdf/pdfKitFactory';
import { collectPdfBuffer } from '@/app-layer/reports/pdf/collect-buffer';
import { addCoverPage } from '@/lib/pdf/layout';
import { reportWording, type ReportWording } from '@/lib/pdf/wording';

let bg: ReportWording;
beforeAll(async () => {
    bg = await reportWording('bg');
});

const META = () => ({ wording: bg, tenantName: 'Акме', reportTitle: 'Регистър на рисковете', generatedAt: '2026-11-28T10:00:00Z' });

async function render(draw: (doc: PDFKit.PDFDocument) => void): Promise<string> {
    const doc = createPdfDocument(META());
    draw(doc);
    // `collectPdfBuffer` ends the document.
    return (await collectPdfBuffer(doc)).toString('latin1');
}

describe('report PDFs embed a Unicode font', () => {
    it('text drawn with no face chosen is Noto Sans, not Helvetica', async () => {
        const pdf = await render((doc) => doc.text('Здравейте — „кавички“'));
        expect(pdf).toMatch(/\/BaseFont \/[A-Z]{6}\+NotoSans-Regular/);
        expect(pdf).not.toContain('/Helvetica');
    });

    it('the bold face is Noto Sans Bold', async () => {
        const pdf = await render((doc) => doc.font(FONT.bold).text('Контрол'));
        expect(pdf).toMatch(/\/BaseFont \/[A-Z]{6}\+NotoSans-Bold/);
    });

    it('the shared layout helpers draw with it too', async () => {
        const pdf = await render((doc) => addCoverPage(doc, META()));
        expect(pdf).toMatch(/NotoSans-Regular/);
        expect(pdf).not.toContain('/Helvetica');
    });
});
