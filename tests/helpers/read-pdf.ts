/**
 * Reads a PDF in a test.
 *
 * pdf.js 1.10, inside pdf-parse, takes the memory behind a Buffer from its first
 * byte and does not ask where in it the file begins. Node cuts a small Buffer out of
 * a block it shares with others (up to 32 KB since the block grew to 64 KB), so the
 * parser may find another Buffer's bytes there and stop with "bad XRef entry", now
 * and then and in no particular test. A copy as a plain Uint8Array has memory of its
 * own. The app's own reader does the same (`src/app-layer/services/pdf-text.ts`).
 */
import pdfParse from 'pdf-parse/lib/pdf-parse.js';

export function readPdf(bytes: Uint8Array, options?: Parameters<typeof pdfParse>[1]) {
    return pdfParse(new Uint8Array(bytes) as unknown as Buffer, options);
}
