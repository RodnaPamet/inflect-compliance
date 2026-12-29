/**
 * A CSV import's file on the staging volume (Islestone module A39a; Islestone's
 * `usecases/import/csv-source.ts`, sub-phase 5.5a, same licensor; its owner
 * decision 739). The upload is written once, read by the dry run into the
 * encrypted staged copy, then deleted: it is never put in the file store,
 * scanned or served.
 *
 * It waits under the directory the module's file uploads use
 * (`PM_FILE_UPLOAD_STAGING_PATH`, which the app and the worker share), in a
 * folder of its own. Until it is whole it has a temporary name, so what an app
 * that stopped left of one is the file sweep's (#6906). Every read streams: the
 * bytes pass through the encoding guess, a streaming `TextDecoder` and the
 * incremental reader, so a file is never held whole. Server only.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

import { internal } from '@/lib/errors/types';
import { temporaryStagedPath, uploadStagingRoot } from '@/lib/pm/files/config';
import {
    CsvRowReader,
    detectDelimiter,
    EncodingSniffer,
    headerOf,
    IMPORT_CSV_LIMITS,
    type ImportCsvDelimiter,
    type ImportCsvEncoding,
    type ImportCsvRefusal,
    type ImportCsvRow,
} from '@/lib/pm/import/csv-file';

const FILE_ID = /^[a-z0-9]{20,40}$/;

/** How a file is read: what the upload found, kept on the import's scope. */
export interface CsvFileShape {
    encoding: ImportCsvEncoding;
    encodingCertain: boolean;
    bomLength: number;
    delimiter: ImportCsvDelimiter;
    headers: string[];
    rowCount: number;
    bytes: number;
}

export class CsvFileRefused extends Error {
    constructor(public readonly reason: ImportCsvRefusal) {
        super(reason);
        this.name = 'CsvFileRefused';
    }
}

export function newCsvFileId(): string {
    return randomBytes(16).toString('hex');
}

/** The file's path; refuses an id that is not one, so no id walks the tree. */
export function csvFilePath(fileId: string): string {
    if (!FILE_ID.test(fileId)) throw internal('Not an import file id');
    return path.join(/*turbopackIgnore: true*/ uploadStagingRoot(), 'imports', `${fileId}.csv`);
}

export async function deleteCsvFile(fileId: string): Promise<void> {
    await rm(csvFilePath(fileId), { force: true });
}

export async function csvFileExists(fileId: string): Promise<boolean> {
    try {
        await stat(csvFilePath(fileId));
        return true;
    } catch {
        return false;
    }
}

/**
 * Write an upload's body to the staging volume, at most `maxBytes`, with its
 * SHA-256 (the file's identity) and the encoding guess. A body over the bound is
 * refused `IMPORT_CSV_FILE_TOO_LARGE`, one shorter than its request declared
 * `IMPORT_CSV_FILE_INCOMPLETE`, and nothing is kept.
 */
export async function saveCsvUpload(
    body: AsyncIterable<Uint8Array>,
    declaredBytes: number,
    maxBytes: number = IMPORT_CSV_LIMITS.maxBytes,
): Promise<{ fileId: string; sha256: string; bytes: number; encoding: ImportCsvEncoding; encodingCertain: boolean; bomLength: number }> {
    if (declaredBytes > maxBytes) throw new CsvFileRefused('IMPORT_CSV_FILE_TOO_LARGE');
    const fileId = newCsvFileId();
    const target = csvFilePath(fileId);
    const temporary = temporaryStagedPath('import');
    await mkdir(path.dirname(target), { recursive: true });
    const hash = createHash('sha256');
    const sniffer = new EncodingSniffer();
    let bytes = 0;
    const counted = async function* () {
        for await (const chunk of body) {
            bytes += chunk.length;
            if (bytes > maxBytes) throw new CsvFileRefused('IMPORT_CSV_FILE_TOO_LARGE');
            hash.update(chunk);
            sniffer.push(chunk);
            yield chunk;
        }
    };
    try {
        // A write that fails (a full volume) rejects here, like a body that breaks off.
        await pipeline(counted, createWriteStream(temporary, { flags: 'wx' }));
        if (bytes === 0) throw new CsvFileRefused('IMPORT_CSV_FILE_EMPTY');
        if (bytes !== declaredBytes) throw new CsvFileRefused('IMPORT_CSV_FILE_INCOMPLETE');
        await rename(temporary, target);
    } catch (err) {
        await rm(temporary, { force: true });
        throw err;
    }
    const guess = sniffer.result();
    return { fileId, sha256: hash.digest('hex'), bytes, encoding: guess.encoding, encodingCertain: guess.certain, bomLength: guess.bomLength };
}

/**
 * Read the file's records in batches, header first. `onBatch` is awaited
 * before the next piece is read. An unterminated quote, a NUL or bytes that
 * are not the named encoding refuse the file.
 */
export async function readCsvRecords(
    fileId: string,
    shape: Pick<CsvFileShape, 'encoding' | 'bomLength'> & { delimiter?: ImportCsvDelimiter },
    onBatch: (rows: ImportCsvRow[], delimiter: ImportCsvDelimiter) => Promise<void>,
): Promise<ImportCsvDelimiter> {
    const decoder = new TextDecoder(shape.encoding, { fatal: shape.encoding === 'utf-8' });
    let delimiter = shape.delimiter;
    let reader: CsvRowReader | null = delimiter ? new CsvRowReader(delimiter) : null;
    let head = '';
    let skip = shape.bomLength;
    const feed = async (text: string) => {
        if (text.includes('\u0000')) throw new CsvFileRefused('IMPORT_CSV_FILE_NOT_TEXT');
        if (!reader) {
            head += text;
            if (head.length < 8_192) return;
            delimiter = detectDelimiter(head);
            reader = new CsvRowReader(delimiter);
            text = head;
            head = '';
        }
        const rows = reader.push(text);
        if (rows.length > 0) await onBatch(rows, delimiter!);
    };
    try {
        for await (const raw of createReadStream(csvFilePath(fileId), { highWaterMark: 1 << 20 })) {
            let chunk = raw as Buffer;
            if (skip > 0) {
                const cut = Math.min(skip, chunk.length);
                chunk = chunk.subarray(cut);
                skip -= cut;
            }
            await feed(decoder.decode(chunk, { stream: true }));
        }
        await feed(decoder.decode());
    } catch (err) {
        if (err instanceof CsvFileRefused) throw err;
        if (err instanceof TypeError) throw new CsvFileRefused('IMPORT_CSV_ENCODING_MISMATCH');
        throw err;
    }
    if (!reader) {
        delimiter = detectDelimiter(head);
        reader = new CsvRowReader(delimiter);
        const rows = (reader as CsvRowReader).push(head);
        if (rows.length > 0) await onBatch(rows, delimiter);
    }
    const last = (reader as CsvRowReader).end();
    if (last === null) throw new CsvFileRefused('IMPORT_CSV_UNTERMINATED_QUOTE');
    if (last.length > 0) await onBatch(last, delimiter!);
    return delimiter!;
}

/**
 * The file's shape: its delimiter, header, row count and the first rows
 * (for the mapping's preview). Refused when it has no header, no rows or
 * more than the bound.
 */
export async function inspectCsvFile(
    fileId: string,
    found: { encoding: ImportCsvEncoding; encodingCertain: boolean; bomLength: number; bytes: number },
    sampleSize = 5,
): Promise<{ shape: CsvFileShape; sample: string[][]; columnValues: Record<string, string[]> }> {
    let headers: string[] | null = null;
    let rowCount = 0;
    const sample: string[][] = [];
    // Each column's distinct values while it holds at most 50 (the status, type and priority steps).
    const values: Array<Map<string, string> | null> = [];
    const delimiter = await readCsvRecords(fileId, found, async (rows) => {
        for (const row of rows) {
            if (headers === null) {
                const h = headerOf(row);
                if (!h.ok) throw new CsvFileRefused(h.reason);
                headers = h.headers;
                continue;
            }
            rowCount++;
            if (rowCount > IMPORT_CSV_LIMITS.maxRows) throw new CsvFileRefused('IMPORT_CSV_TOO_MANY_ROWS');
            if (sample.length < sampleSize) sample.push(row.cells.slice(0, headers.length).map((c) => c.slice(0, 500)));
            for (let i = 0; i < headers.length; i++) {
                if (values[i] === null) continue;
                const seen = (values[i] ??= new Map());
                const cell = (row.cells[i] ?? '').trim().replace(/\s+/g, ' ');
                if (!cell || cell.length > 100) continue;
                const folded = cell.toLocaleLowerCase('en');
                if (!seen.has(folded)) seen.set(folded, cell);
                if (seen.size > 50) values[i] = null;
            }
        }
    });
    if (headers === null) throw new CsvFileRefused('IMPORT_CSV_FILE_EMPTY');
    if (rowCount === 0) throw new CsvFileRefused('IMPORT_CSV_NO_ROWS');
    return {
        shape: { encoding: found.encoding, encodingCertain: found.encodingCertain, bomLength: found.bomLength, delimiter, headers, rowCount, bytes: found.bytes },
        sample,
        columnValues: Object.fromEntries(
            values.flatMap((m, i) => (m && m.size > 0 ? [[String(i), [...m.values()].sort((a, b) => a.localeCompare(b, 'en'))]] : [])),
        ),
    };
}
