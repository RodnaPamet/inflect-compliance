/**
 * Opening a stored file as a table, whatever it is called.
 *
 * What a file IS comes from its first bytes. Its name and the type a browser
 * sent decide nothing: Windows labels a CSV `application/vnd.ms-excel`, and many
 * systems save an HTML page as `.xls`.
 *
 * A CSV file is read from its stream and never copied. An .xlsx keeps its
 * directory at its END, and a storage provider answers a stream with no byte
 * range, so it is copied to a temporary file first: at most `maxBytes.xlsx`
 * (200 MB) of disk, 64 KB of memory. The file is removed from its directory as
 * soon as it is open, so a worker that is killed leaves nothing behind.
 */
import { mkdtemp, open as openFile, rm, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { eventLoopTurns, inPieces, type TabularSource } from './bytes';
import { csvRows, inspectCsv, type CsvShape } from './csv';
import type { CsvDelimiter, CsvEncoding } from './csv-text';
import { TABULAR_LIMITS, TabularRefusal, type TabularLimits, type TabularRows, type TabularRowsOptions } from './types';
import { XlsxWorkbook, type TabularSheet } from './xlsx';

export type TabularKind = 'csv' | 'xlsx';

export interface TabularOpenOptions {
    /** The size the file is known to have; one that is not that size is refused. */
    bytes?: number;
    /** How this CSV file was found to be read: it is not inspected again. */
    csvShape?: CsvShape;
    /** Read a CSV file as this, whatever it looks like. UTF-16 without a byte-order mark is read only when it is named here. */
    encoding?: CsvEncoding;
    delimiter?: CsvDelimiter;
    limits?: Partial<TabularLimits>;
    /** Where an .xlsx is copied while it is open; the system's temporary directory by default. */
    tempDir?: string;
}

export interface TabularFile {
    readonly kind: TabularKind;
    /** How a CSV file is read; null for a workbook. */
    readonly csv: CsvShape | null;
    /** The sheets with rows, hidden ones marked. A CSV file has one, without a name. */
    readonly sheets: readonly TabularSheet[];
    /**
     * Its rows, header first. `sheet` is a name or an index; absent, the first
     * one that is not hidden. Every call reads the file from its start.
     */
    rows(options?: TabularRowsOptions & { sheet?: string | number }): TabularRows;
    /** Always call it, also after a refusal from `rows`. */
    close(): Promise<void>;
}

/** Enough to tell every kind apart. */
const HEAD_BYTES = 4096;

type FoundKind = TabularKind | 'ole' | 'markup' | 'other';

const startsWith = (head: Uint8Array, bytes: readonly number[]) => head.length >= bytes.length && bytes.every((b, i) => head[i] === b);

/**
 * What the first bytes of a file say it is. `ole` is an .xls or a
 * password-protected workbook. UTF-16 without a byte-order mark is full of bytes
 * no text has, so it is a table only to a caller who names its encoding.
 */
export function kindOf(head: Uint8Array, encoding?: CsvEncoding): FoundKind {
    if (startsWith(head, [0x50, 0x4b, 0x03, 0x04]) || startsWith(head, [0x50, 0x4b, 0x05, 0x06])) return 'xlsx';
    if (startsWith(head, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return 'ole';
    const marked = startsWith(head, [0xff, 0xfe]) ? 'utf-16le' : startsWith(head, [0xfe, 0xff]) ? 'utf-16be' : null;
    const utf16 = marked ?? (encoding === 'utf-16le' || encoding === 'utf-16be' ? encoding : null);
    const text = new TextDecoder(utf16 ?? 'utf-8').decode(head).trimStart();
    if (/^<(?:\?xml|!doctype|html|head|meta|style|body|table)[\s>]/i.test(text)) return 'markup';
    // `%PDF-`, `{\rtf`, gzip; then anything with a byte no text has.
    if (/^(?:%PDF-|\{\\rtf)/.test(new TextDecoder().decode(head).trimStart()) || startsWith(head, [0x1f, 0x8b])) return 'other';
    if (utf16 === null && head.some((b) => b < 9 || (b > 13 && b < 26))) return 'other';
    return 'csv';
}

/** The first bytes of a stream, and the whole stream again from its start. */
async function peek(chunks: AsyncIterable<Uint8Array>): Promise<{ head: Uint8Array; whole: AsyncIterable<Uint8Array>; stop: () => Promise<void> }> {
    const source = chunks[Symbol.asyncIterator]();
    const taken: Uint8Array[] = [];
    let bytes = 0;
    let done = false;
    while (bytes < HEAD_BYTES && !done) {
        const next = await source.next();
        if (next.done) done = true;
        else {
            taken.push(next.value);
            bytes += next.value.length;
        }
    }
    const stop = async () => {
        await source.return?.();
    };
    return {
        head: Buffer.concat(taken).subarray(0, HEAD_BYTES),
        stop,
        whole: (async function* () {
            try {
                yield* taken;
                while (!done) {
                    const next = await source.next();
                    if (next.done) return;
                    yield next.value;
                }
            } finally {
                await stop();
            }
        })(),
    };
}

/**
 * Whether an OLE file is a password-protected workbook rather than an .xls:
 * Office wraps one in a stream named `EncryptedPackage`. A directory entry is
 * 128 bytes on a 128-byte boundary: its name in UTF-16, then the name's length.
 */
async function isEncryptedPackage(chunks: AsyncIterable<Uint8Array>, maxBytes: number): Promise<boolean> {
    const name = Buffer.from('EncryptedPackage\0', 'utf16le');
    let carry = Buffer.alloc(0);
    let bytes = 0;
    const turn = eventLoopTurns();
    for await (const piece of inPieces(chunks)) {
        bytes += piece.length;
        if (bytes > maxBytes) return false;
        const text = Buffer.concat([carry, piece]);
        const whole = text.length - (text.length % 128);
        for (let at = 0; at < whole; at += 128) {
            if (text.readUInt16LE(at + 64) === name.length && text.compare(name, 0, name.length, at, at + name.length) === 0) return true;
        }
        carry = Buffer.from(text.subarray(whole));
        await turn();
    }
    return false;
}

/** Copy a stream to a file nobody else can name, bounded. The caller closes the handle. */
async function spool(chunks: AsyncIterable<Uint8Array>, maxBytes: number, tempDir: string): Promise<{ file: FileHandle; bytes: number }> {
    const directory = await mkdtemp(path.join(/*turbopackIgnore: true*/ tempDir, 'tabular-'));
    let file: FileHandle | undefined;
    try {
        file = await openFile(path.join(/*turbopackIgnore: true*/ directory, 'file'), 'wx+', 0o600);
        // Open, it needs no name.
        await rm(directory, { recursive: true, force: true });
        let bytes = 0;
        for await (const chunk of chunks) {
            if (bytes + chunk.length > maxBytes) throw new TabularRefusal('TABULAR_FILE_TOO_LARGE', { limit: maxBytes });
            for (let at = 0; at < chunk.length; ) at += (await file.write(chunk, at, chunk.length - at, bytes + at)).bytesWritten;
            bytes += chunk.length;
        }
        return { file, bytes };
    } catch (err) {
        await file?.close();
        await rm(directory, { recursive: true, force: true });
        throw err;
    }
}

/**
 * Open a stored file as a table, or refuse it by name. `source` is called once
 * here and, for a CSV file, once more for each `rows()`.
 */
export async function openTabular(source: TabularSource, options: TabularOpenOptions = {}): Promise<TabularFile> {
    const limits: TabularLimits = { ...TABULAR_LIMITS, ...options.limits };
    const assertSize = (bytes: number) => {
        if (options.bytes !== undefined && bytes !== options.bytes) throw new TabularRefusal('TABULAR_FILE_INCOMPLETE');
    };
    const { head, whole, stop } = await peek(await source());
    const kind = kindOf(head, options.csvShape?.encoding ?? options.encoding);

    if (head.length === 0 || kind === 'markup' || kind === 'other') {
        await stop();
        if (head.length === 0) throw new TabularRefusal('TABULAR_FILE_EMPTY');
        throw new TabularRefusal(kind === 'markup' ? 'TABULAR_MARKUP_NOT_SUPPORTED' : 'TABULAR_NOT_A_TABLE');
    }

    if (kind === 'ole') {
        throw new TabularRefusal((await isEncryptedPackage(whole, limits.maxBytes.xlsx)) ? 'TABULAR_PASSWORD_PROTECTED' : 'TABULAR_XLS_NOT_SUPPORTED');
    }

    if (kind === 'csv') {
        let shape = options.csvShape;
        if (shape) await stop();
        else shape = await inspectCsv(whole, limits.maxBytes.csv, { encoding: options.encoding, delimiter: options.delimiter });
        assertSize(shape.bytes);
        const read = shape;
        return {
            kind,
            csv: read,
            sheets: [{ index: 0, name: null, hidden: false }],
            rows(rowOptions = {}) {
                if (rowOptions.sheet !== undefined && rowOptions.sheet !== 0) throw new TabularRefusal('TABULAR_SHEET_NOT_FOUND');
                return csvRows(async () => source(), read, rowOptions, limits);
            },
            close: async () => {},
        };
    }

    const { file, bytes } = await spool(whole, limits.maxBytes.xlsx, options.tempDir ?? tmpdir());
    try {
        assertSize(bytes);
        const workbook = await XlsxWorkbook.open(file, bytes, limits);
        return { kind, csv: null, sheets: workbook.sheets, rows: (rowOptions = {}) => workbook.rows(rowOptions), close: () => file.close() };
    } catch (err) {
        await file.close();
        throw err;
    }
}
