/**
 * Reading a CSV import file (Islestone module A39a; Islestone's
 * `src/lib/import/csv-file.ts`, sub-phase 5.5a, same licensor; its owner
 * decision 739). Pure: bytes or text in, a header and numbered rows out, or
 * one named refusal. No I/O, no database.
 *
 * The CRM's importer reads its files the same way (`src/lib/crm/import-file.ts`),
 * with its own limits. A file here is up to 10 MB, so it is never held whole:
 * the incremental reader (`CsvRowReader`) and the streaming encoding guess
 * (`EncodingSniffer`) are the shared ones of `src/lib/tabular/csv-text.ts`,
 * read without limits of their own; the limits, the delimiter guess, the
 * header's rules and the refusal codes below are this module's.
 *
 * The rules:
 *
 * - ENCODING. A byte-order mark decides (UTF-8, UTF-16 LE or BE). Without
 *   one, strict UTF-8 is tried first; a file that is not valid UTF-8 is read
 *   as a single-byte code page: windows-1251 (Cyrillic) when most of its
 *   high bytes sit in runs, windows-1252 (Western) when they sit alone. That
 *   guess is shown to the person importing, who may name the encoding
 *   instead; it is never silent.
 * - DELIMITER. Comma, semicolon or tab, whichever splits the first lines into
 *   the same number of cells most often (a Bulgarian Excel saves `;`).
 * - QUOTES. RFC 4180: a quoted cell may hold the delimiter, a doubled quote
 *   and line breaks. An unterminated quote refuses the whole file, because
 *   every row after it would be misread.
 * - LIMITS. A file over `maxBytes`, more than `maxRows` rows or a header of
 *   more than `maxColumns` cells is refused. A row with more cells than the
 *   header, or a cell over `maxCellChars`, is refused on its own later (the
 *   file is still readable), so its line number reaches the refused list.
 *
 * Each row carries the line of the file it STARTS on (the header is line 1).
 */

import { CsvRowReader, detectEncoding, EncodingSniffer, parseDelimited } from '@/lib/tabular/csv-text';

export { CsvRowReader, detectEncoding, EncodingSniffer, parseDelimited };

export const IMPORT_CSV_LIMITS = {
    /** What Next.js hands a route of a request's body behind the middleware (`proxyClientMaxBodySize`, its default): Islestone's 100 MB needs that raised, or an upload in pieces. */
    maxBytes: 10 * 1024 * 1024,
    maxRows: 100_000,
    maxColumns: 1_000,
    maxCellChars: 100_000,
} as const;

export const IMPORT_CSV_ENCODINGS = ['utf-8', 'utf-16le', 'utf-16be', 'windows-1251', 'windows-1252'] as const;
export type ImportCsvEncoding = (typeof IMPORT_CSV_ENCODINGS)[number];

export const IMPORT_CSV_DELIMITERS = [',', ';', '\t'] as const;
export type ImportCsvDelimiter = (typeof IMPORT_CSV_DELIMITERS)[number];

export type ImportCsvRefusal =
    | 'IMPORT_CSV_FILE_EMPTY'
    | 'IMPORT_CSV_FILE_TOO_LARGE'
    | 'IMPORT_CSV_FILE_INCOMPLETE'
    | 'IMPORT_CSV_FILE_NOT_TEXT'
    | 'IMPORT_CSV_ENCODING_MISMATCH'
    | 'IMPORT_CSV_UNTERMINATED_QUOTE'
    | 'IMPORT_CSV_HEADER_EMPTY'
    | 'IMPORT_CSV_TOO_MANY_COLUMNS'
    | 'IMPORT_CSV_TOO_MANY_ROWS'
    | 'IMPORT_CSV_NO_ROWS';

export interface ImportCsvRow {
    /** The line of the file the row starts on; the header is line 1. */
    line: number;
    cells: string[];
}

export interface ImportCsvFile {
    encoding: ImportCsvEncoding;
    /** Whether the encoding was read from a byte-order mark or strict UTF-8 (true), or guessed (false). */
    encodingCertain: boolean;
    delimiter: ImportCsvDelimiter;
    headers: string[];
    rows: ImportCsvRow[];
}

export type ImportCsvResult = { ok: true; file: ImportCsvFile } | { ok: false; reason: ImportCsvRefusal };

function decode(bytes: Uint8Array, encoding: ImportCsvEncoding, bomLength: number): string | null {
    try {
        return new TextDecoder(encoding, { fatal: encoding === 'utf-8' }).decode(bytes.subarray(bomLength));
    } catch {
        return null;
    }
}

function bomLengthFor(bytes: Uint8Array, encoding: ImportCsvEncoding): number {
    const detected = detectEncoding(bytes);
    return detected.encoding === encoding ? detected.bomLength : 0;
}

/** The delimiter that splits the first lines most consistently. */
export function detectDelimiter(text: string): ImportCsvDelimiter {
    let best: ImportCsvDelimiter = ',';
    let bestScore = -1;
    for (const d of IMPORT_CSV_DELIMITERS) {
        const rows = parseDelimited(text.slice(0, 8_192), d);
        if (!rows || rows.length === 0) continue;
        const sample = rows.slice(0, 10);
        const width = sample[0].cells.length;
        if (width < 2) continue;
        const consistent = sample.filter((r) => r.cells.length === width).length;
        const score = consistent * 100 + width;
        if (score > bestScore) {
            best = d;
            bestScore = score;
        }
    }
    return best;
}

/** The header row's names, trailing empty ones dropped; a refusal when one between named ones is empty or there are too many. */
export function headerOf(row: ImportCsvRow | undefined): { ok: true; headers: string[] } | { ok: false; reason: ImportCsvRefusal } {
    if (!row) return { ok: false, reason: 'IMPORT_CSV_FILE_EMPTY' };
    const headers = row.cells.map((h) => h.trim());
    while (headers.length > 0 && headers[headers.length - 1] === '') headers.pop();
    // A column with no name between named ones cannot be shown in the
    // mapping, so the file is refused rather than guessed at.
    if (headers.length === 0 || headers.some((h) => h === '')) return { ok: false, reason: 'IMPORT_CSV_HEADER_EMPTY' };
    if (headers.length > IMPORT_CSV_LIMITS.maxColumns) return { ok: false, reason: 'IMPORT_CSV_TOO_MANY_COLUMNS' };
    return { ok: true, headers };
}

/**
 * Read an import file held whole. `encoding` and `delimiter` override the
 * detection; an overriding encoding the bytes cannot be (not UTF-8 when
 * UTF-8 is named) is refused rather than read with replacement characters.
 */
export function readImportFile(
    bytes: Uint8Array,
    options: { encoding?: ImportCsvEncoding; delimiter?: ImportCsvDelimiter } = {},
): ImportCsvResult {
    if (bytes.length === 0) return { ok: false, reason: 'IMPORT_CSV_FILE_EMPTY' };
    if (bytes.length > IMPORT_CSV_LIMITS.maxBytes) return { ok: false, reason: 'IMPORT_CSV_FILE_TOO_LARGE' };

    const detected = detectEncoding(bytes);
    const encoding = options.encoding ?? detected.encoding;
    const certain = options.encoding ? true : detected.certain;
    const text = decode(bytes, encoding, options.encoding ? bomLengthFor(bytes, encoding) : detected.bomLength);
    if (text === null) return { ok: false, reason: 'IMPORT_CSV_ENCODING_MISMATCH' };
    // A NUL is binary content (a spreadsheet saved as .xlsx, an image).
    if (text.includes('\u0000')) return { ok: false, reason: 'IMPORT_CSV_FILE_NOT_TEXT' };

    const delimiter = options.delimiter ?? detectDelimiter(text);
    const parsed = parseDelimited(text, delimiter);
    if (parsed === null) return { ok: false, reason: 'IMPORT_CSV_UNTERMINATED_QUOTE' };
    if (parsed.length === 0) return { ok: false, reason: 'IMPORT_CSV_FILE_EMPTY' };

    const [headerRow, ...rows] = parsed;
    const header = headerOf(headerRow);
    if (!header.ok) return header;
    if (rows.length === 0) return { ok: false, reason: 'IMPORT_CSV_NO_ROWS' };
    if (rows.length > IMPORT_CSV_LIMITS.maxRows) return { ok: false, reason: 'IMPORT_CSV_TOO_MANY_ROWS' };

    return { ok: true, file: { encoding, encodingCertain: certain, delimiter, headers: header.headers, rows } };
}

/** Why a single row is refused, before any mapping: more cells than the header, or a cell too long. */
export function rowShapeRefusal(row: ImportCsvRow, headerCount: number): 'IMPORT_CSV_ROW_TOO_WIDE' | 'IMPORT_CSV_CELL_TOO_LONG' | null {
    let width = row.cells.length;
    // Trailing empty cells beyond the header (a spreadsheet's padding) are not a wider row.
    while (width > headerCount && row.cells[width - 1]!.trim() === '') width--;
    if (width > headerCount) return 'IMPORT_CSV_ROW_TOO_WIDE';
    if (row.cells.some((c) => c.length > IMPORT_CSV_LIMITS.maxCellChars)) return 'IMPORT_CSV_CELL_TOO_LONG';
    return null;
}
