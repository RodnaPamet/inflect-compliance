/**
 * A PDF read a range of pages at a time, against the real service.
 *
 *   DOC_PARSER_BASE_URL=http://127.0.0.1:5001 \
 *     npx tsx scripts/parse-fidelity/page-ranges.ts
 *
 * The client asks for a PDF in ranges of `DOCLING_PAGES_PER_REQUEST` pages
 * (`src/lib/ai/parsing/docling-provider.ts`), because a long one took the
 * container past its memory limit. No document of the fidelity set is longer
 * than one range, so the set says nothing about how ranges are put together,
 * nor about the sentence the service answers with past a document's last page,
 * which the client reads word for word. This makes a PDF of exactly two ranges,
 * the length that draws that sentence, and parses it through the app's seam.
 *
 * It fails unless the parse is whole: every page counted, and each page's own
 * line read once, on its page. Prints counts and page numbers only.
 */
import PDFDocument from 'pdfkit';

/** One length for every page, so no page's line is the start of another's. */
const marker = (page: number) => `Marker line ${1000 + page}`;

/** A PDF of `pages` pages, each a heading and the one line that names it. */
function pdfOf(pages: number): Promise<Uint8Array> {
    return new Promise((resolve, reject) => {
        const doc = new PDFDocument({ size: 'A4', margin: 72 });
        const parts: Buffer[] = [];
        doc.on('data', (b: Buffer) => parts.push(b));
        doc.on('end', () => resolve(new Uint8Array(Buffer.concat(parts))));
        doc.on('error', reject);
        for (let page = 1; page <= pages; page += 1) {
            if (page > 1) doc.addPage();
            doc.fontSize(18).text(`${page}. Control area ${page}`).moveDown();
            doc.fontSize(11).text(`${marker(page)} belongs to this page and to no other page of the document.`);
        }
        doc.end();
    });
}

async function main(): Promise<void> {
    const { DOCLING_PAGES_PER_REQUEST } = await import('@/lib/ai/parsing/docling-provider');
    const { resolveDocumentParser } = await import('@/lib/ai/parsing');
    const parser = resolveDocumentParser();
    if (parser.backend === 'stub') throw new Error('DOC_PARSER_BASE_URL is unset: the seam resolved the stub, not the service');

    const pages = DOCLING_PAGES_PER_REQUEST * 2;
    const result = await parser.parse({ bytes: await pdfOf(pages), mime: 'application/pdf' });
    if (!result.ok) throw new Error(`a ${pages}-page PDF read in ranges was refused: ${result.reason}`);

    const { document } = result;
    const wrong: string[] = [];
    if (document.pages !== pages) wrong.push(`it reports ${document.pages} pages, not ${pages}`);
    for (let page = 1; page <= pages; page += 1) {
        const on = document.sections.filter((s) => s.paragraphs.some((p) => p.includes(marker(page)))).map((s) => s.page);
        if (on.length !== 1 || on[0] !== page) wrong.push(`page ${page}'s line was read on page(s) ${on.join(', ') || 'none'}`);
    }
    if (wrong.length > 0) throw new Error(`a ${pages}-page PDF read in ranges is not whole: ${wrong.join('; ')}`);
    console.log(`page ranges: a ${pages}-page PDF read whole, ${DOCLING_PAGES_PER_REQUEST} pages at a time`);
}

main().catch((err: unknown) => {
    console.log(`::error::Page ranges: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
});
