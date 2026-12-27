/**
 * Whose name a PDF carries (#6818). A module's record or report is often made for a
 * client, so it names the module and says nothing about compliance. A compliance
 * report says what it always said.
 */
import { addCoverPage, applyHeadersAndFooters } from '@/lib/pdf/layout';
import { createPdfDocument } from '@/lib/pdf/pdfKitFactory';
import type { ReportMeta } from '@/lib/pdf/types';
import { reportWording } from '@/lib/pdf/wording';
import { PDF_MADE_WITH, pdfBytesOf } from '@/lib/pm/pdf-draw';
import { readPdf } from '../helpers/read-pdf';

async function documentOf(locale: 'en' | 'bg', more: Partial<ReportMeta>) {
    const meta: ReportMeta = { wording: await reportWording(locale), tenantName: 'Acme', reportTitle: 'Handover', generatedAt: '2026-12-27T00:00:00.000Z', contentHash: 'abcdef0123456789', ...more };
    const doc = createPdfDocument(meta);
    addCoverPage(doc, meta);
    doc.addPage().text('Body');
    applyHeadersAndFooters(doc, meta);
    const { text, info } = await readPdf(await pdfBytesOf(doc));
    return { text, creator: (info as { Creator: string }).Creator };
}

describe.each([
    ['en', 'CONFIDENTIAL', 'Hash: abcdef012345'],
    ['bg', 'ПОВЕРИТЕЛНО', 'abcdef012345'],
] as const)('a PDF in %s', (locale, marked, hash) => {
    it('of the project module names it, and nobody is told that it is confidential', async () => {
        const { text, creator } = await documentOf(locale, { madeWith: PDF_MADE_WITH });
        expect(text).toContain(`Islestone |`);
        expect(text).toContain(hash);
        expect(text).not.toContain(marked);
        expect(text).not.toMatch(/compliance|съответстви/i);
        expect(creator).toBe('Islestone');
    });

    it('of the compliance product keeps its note on the cover and in the footer', async () => {
        const { text, creator } = await documentOf(locale, {});
        expect(text.split(marked)).toHaveLength(3);
        expect(text).toContain('Inflect Compliance');
        expect(text).toContain(hash);
        expect(creator).toBe('Inflect Compliance');
    });
});
