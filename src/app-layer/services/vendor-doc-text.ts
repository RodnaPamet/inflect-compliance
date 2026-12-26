/**
 * Vendor-document text extraction — the plumbing that turns a stored
 * VendorDocument file (usually a SOC 2 / ISO / pen-test PDF) into raw text
 * for the AI extractor. Kept separate from the AI + usecase layers so the
 * PDF dependency is isolated and swappable.
 */
import { getProviderByName, assertTenantKey } from '@/lib/storage';
import { isDownloadAllowed, getBlockedReason } from '@/lib/storage/av-scan';
import type { StorageProviderType } from '@/lib/storage/types';
import { runInTenantContext } from '@/lib/db-context';
import { badRequest, forbidden, rateLimited } from '@/lib/errors/types';
import type { RequestContext } from '../types';
import { readPdfText } from './pdf-text';

/**
 * Hard ceiling on bytes pulled out of storage for text extraction. The file is
 * buffered whole before it is read, and 25 MB comfortably covers a SOC 2 /
 * pen-test report.
 */
const MAX_EXTRACT_BYTES = 25 * 1024 * 1024;

/**
 * Wall-clock ceiling for the storage read. A provider that accepts the
 * connection and then stalls would otherwise hold the extraction job open
 * indefinitely — the stream has no inherent timeout.
 */
const READ_TIMEOUT_MS = 30_000;

/** Pages beyond this are ignored. */
const MAX_PDF_PAGES = 500;

/** Text beyond this is dropped. The extractor sends the model 60,000 characters at most. */
const MAX_TEXT_CHARS = 500_000;

/**
 * What reading one PDF may take. A 500-page report needs about a second and
 * under 80 MB; a file that needs far more is refused, because its size on disk
 * says nothing about what its pages unpack to.
 */
const PDF_DEADLINE_MS = 10_000;
const PDF_MAX_MEMORY_BYTES = 128 * 1024 * 1024;

/** One document is read at a time in this process; this many may wait. */
const MAX_WAITING = 4;

const tooLargeToRead = () =>
    badRequest('This document is too large or too complex to read. Split it into smaller documents.', {
        reason: 'DOCUMENT_TOO_LARGE_TO_READ',
    });

let waiting = 0;
let previous: Promise<unknown> = Promise.resolve();

/**
 * Run `read` once the reads before it have ended, so the cost of reading stays
 * the cost of ONE document however many are asked for at once.
 */
async function inTurn<T>(read: () => Promise<T>): Promise<T> {
    if (waiting > MAX_WAITING) {
        throw rateLimited('Other documents are being read. Try again in a minute.');
    }
    waiting += 1;
    const turn = previous.then(read, read);
    previous = turn;
    try {
        return await turn;
    } finally {
        waiting -= 1;
    }
}

/** Extract text from a PDF, within the page, text, time and memory limits. */
async function extractPdfText(bytes: Buffer): Promise<string> {
    const result = await readPdfText(bytes, {
        maxPages: MAX_PDF_PAGES,
        maxChars: MAX_TEXT_CHARS,
        deadlineMs: PDF_DEADLINE_MS,
        maxMemoryBytes: PDF_MAX_MEMORY_BYTES,
    });
    if (result.ok) return result.text;
    if (result.reason === 'LIMIT') throw tooLargeToRead();
    throw badRequest('This PDF cannot be read. It may be damaged or password-protected.', {
        reason: 'PDF_UNREADABLE',
    });
}

/**
 * Collect a readable stream into a Buffer, bounded in both size and time.
 *
 * Aborts as soon as the accumulated length crosses the cap rather than
 * after the fact, so an oversized object never fully materialises.
 */
async function streamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let total = 0;

    const deadline = new Promise<never>((_resolve, reject) => {
        const timer = setTimeout(
            () => reject(new Error('vendor-doc-text: storage read timed out')),
            READ_TIMEOUT_MS,
        );
        if (typeof timer.unref === 'function') timer.unref();
    });

    const collect = (async () => {
        for await (const chunk of stream) {
            const buf =
                typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer);
            total += buf.length;
            if (total > MAX_EXTRACT_BYTES) {
                throw tooLargeToRead();
            }
            chunks.push(buf);
        }
        return Buffer.concat(chunks);
    })();

    return Promise.race([collect, deadline]);
}

/**
 * Read the text of a stored file by its FileRecord id. Parses PDFs via
 * pdf-parse; returns other mime types' bytes as UTF-8 text (plain-text
 * reports). Returns null when the file can't be resolved.
 *
 * It opens its own short transaction for the row and holds none while it reads
 * the file, which can take longer than a transaction may stay open.
 */
export async function getFileRecordText(ctx: RequestContext, fileId: string): Promise<string | null> {
    const file = await runInTenantContext(ctx, (db) =>
        db.fileRecord.findFirst({
            where: { id: fileId, tenantId: ctx.tenantId },
            select: {
                pathKey: true,
                mimeType: true,
                storageProvider: true,
                sizeBytes: true,
                status: true,
                scanStatus: true,
            },
        }),
    );
    if (!file) return null;

    // Only fully-stored files have a byte stream worth reading. An UPLOADING
    // or QUARANTINED row has a pathKey but not necessarily an object behind
    // it. Matches the download gate in evidence.ts.
    if (file.status !== 'STORED') return null;

    // AV gate. Extraction feeds the document text to the AI extractor and
    // persists it for the reviewer, so a malicious payload here reaches both
    // a model prompt and a human surface — the same shared predicate the
    // evidence download path uses, not a local reimplementation.
    if (!isDownloadAllowed(file.scanStatus)) {
        throw forbidden(getBlockedReason(file.scanStatus));
    }

    // The row was fetched scoped to tenantId, but the pathKey it carries is
    // what actually addresses storage — and nothing so far has checked that
    // the two agree. A pathKey pointing at another tenant's prefix (bad
    // backfill, a bug in an upload path, a tampered row) would otherwise be
    // read straight out of the wrong bucket. This is the guard evidence.ts
    // and file.ts already apply before any storage operation.
    assertTenantKey(file.pathKey, ctx.tenantId);

    if (file.sizeBytes > MAX_EXTRACT_BYTES) throw tooLargeToRead();

    const provider = getProviderByName((file.storageProvider ?? 'local') as StorageProviderType);
    const isPdf = file.mimeType === 'application/pdf' || file.pathKey.toLowerCase().endsWith('.pdf');
    return inTurn(async () => {
        const buffer = await streamToBuffer(provider.readStream(file.pathKey));
        return isPdf ? extractPdfText(buffer) : buffer.toString('utf-8').slice(0, MAX_TEXT_CHARS);
    });
}
