/**
 * Reading a CRM import file (Inflect Business P03.3). Pure: bytes in, a
 * header and numbered rows out, or one named refusal. No I/O, no database.
 *
 * - ENCODING. A byte-order mark decides (UTF-8, UTF-16 LE or BE). Without
 *   one, strict UTF-8 is tried first; a file that is not valid UTF-8 is read
 *   as a single-byte code page: windows-1251 (Cyrillic) when most of its
 *   letters are high bytes, windows-1252 (Western) when they are mostly ASCII.
 *   That guess is shown to the person importing, who may name the encoding
 *   instead; it is never silent.
 * - DELIMITER. Comma, semicolon or tab, whichever splits the first lines into
 *   the same number of cells most often (a Bulgarian Excel saves `;`). The
 *   person may name it instead.
 * - QUOTES. RFC 4180: a quoted cell may hold the delimiter, a doubled quote
 *   and line breaks. An unterminated quote refuses the whole file, because
 *   every row after it would be misread.
 * - LIMITS. A file over `maxBytes`, more than `maxRows` rows or a header of
 *   more than `maxColumns` cells is refused. A row with more cells than the
 *   header, or a cell over `maxCellChars`, is rejected on its own later (the
 *   file is still readable), so its line number reaches the reject list.
 *
 * Each row carries the line of the file it STARTS on (the header is line 1),
 * so a reject names the line a person finds in their spreadsheet.
 */

export const CRM_IMPORT_LIMITS = {
    maxBytes: 2 * 1024 * 1024,
    maxRows: 5_000,
    maxColumns: 40,
    maxCellChars: 1_000,
} as const;

export const CRM_IMPORT_ENCODINGS = ['utf-8', 'utf-16le', 'utf-16be', 'windows-1251', 'windows-1252'] as const;
export type CrmImportEncoding = (typeof CRM_IMPORT_ENCODINGS)[number];

export const CRM_IMPORT_DELIMITERS = [',', ';', '\t'] as const;
export type CrmImportDelimiter = (typeof CRM_IMPORT_DELIMITERS)[number];

export type CrmImportFileRefusal =
    | 'CRM_IMPORT_FILE_EMPTY'
    | 'CRM_IMPORT_FILE_TOO_LARGE'
    | 'CRM_IMPORT_FILE_NOT_TEXT'
    | 'CRM_IMPORT_ENCODING_MISMATCH'
    | 'CRM_IMPORT_UNTERMINATED_QUOTE'
    | 'CRM_IMPORT_HEADER_EMPTY'
    | 'CRM_IMPORT_TOO_MANY_COLUMNS'
    | 'CRM_IMPORT_TOO_MANY_ROWS'
    | 'CRM_IMPORT_NO_ROWS';

export interface CrmImportFileRow {
    /** The line of the file the row starts on; the header is line 1. */
    line: number;
    cells: string[];
}

export interface CrmImportFile {
    encoding: CrmImportEncoding;
    /** Whether the encoding was read from a byte-order mark or strict UTF-8 (true), or guessed (false). */
    encodingCertain: boolean;
    delimiter: CrmImportDelimiter;
    headers: string[];
    rows: CrmImportFileRow[];
}

export type CrmImportFileResult = { ok: true; file: CrmImportFile } | { ok: false; reason: CrmImportFileRefusal };

/** The encoding of `bytes`, and how many leading bytes are its byte-order mark. */
export function detectEncoding(bytes: Uint8Array): { encoding: CrmImportEncoding; bomLength: number; certain: boolean } {
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
        return { encoding: 'utf-8', bomLength: 3, certain: true };
    }
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return { encoding: 'utf-16le', bomLength: 2, certain: true };
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return { encoding: 'utf-16be', bomLength: 2, certain: true };
    try {
        new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        return { encoding: 'utf-8', bomLength: 0, certain: true };
    } catch {
        // Not UTF-8: a single-byte code page. In windows-1251 every Cyrillic
        // letter is a byte of 0xC0 or more, so a Bulgarian word is a RUN of
        // high bytes; in windows-1252 an accented letter sits alone between
        // ASCII letters ("Café", "Müller"). The share of high bytes that sit
        // in runs decides, whatever share of the file is ASCII (headers,
        // addresses and numbers are).
        let high = 0;
        let inRuns = 0;
        let run = 0;
        for (const b of bytes) {
            if (b >= 0xc0) {
                high++;
                run++;
                continue;
            }
            if (run >= 2) inRuns += run;
            run = 0;
        }
        if (run >= 2) inRuns += run;
        const encoding = high > 0 && inRuns / high >= 0.5 ? 'windows-1251' : 'windows-1252';
        return { encoding, bomLength: 0, certain: false };
    }
}

function decode(bytes: Uint8Array, encoding: CrmImportEncoding, bomLength: number): string | null {
    try {
        return new TextDecoder(encoding, { fatal: encoding === 'utf-8' }).decode(bytes.subarray(bomLength));
    } catch {
        return null;
    }
}

function bomLengthFor(bytes: Uint8Array, encoding: CrmImportEncoding): number {
    const detected = detectEncoding(bytes);
    return detected.encoding === encoding ? detected.bomLength : 0;
}

/** Split text into records; null when a quote is never closed. */
export function parseDelimited(text: string, delimiter: CrmImportDelimiter): CrmImportFileRow[] | null {
    const rows: CrmImportFileRow[] = [];
    let cells: string[] = [];
    let cell = '';
    let inQuotes = false;
    let line = 1;
    let rowLine = 1;
    let cellStarted = false;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (inQuotes) {
            if (ch === '"') {
                if (text[i + 1] === '"') {
                    cell += '"';
                    i++;
                } else {
                    inQuotes = false;
                }
            } else {
                if (ch === '\n') line++;
                cell += ch;
            }
            continue;
        }
        if (ch === '"' && !cellStarted) {
            inQuotes = true;
            cellStarted = true;
        } else if (ch === delimiter) {
            cells.push(cell);
            cell = '';
            cellStarted = false;
        } else if (ch === '\r' || ch === '\n') {
            if (ch === '\r' && text[i + 1] === '\n') i++;
            cells.push(cell);
            rows.push({ line: rowLine, cells });
            cells = [];
            cell = '';
            cellStarted = false;
            line++;
            rowLine = line;
        } else {
            cell += ch;
            cellStarted = true;
        }
    }
    if (inQuotes) return null;
    if (cellStarted || cells.length > 0 || cell.length > 0) {
        cells.push(cell);
        rows.push({ line: rowLine, cells });
    }
    // A blank line is no row.
    return rows.filter((r) => r.cells.some((c) => c.trim().length > 0));
}

/** The delimiter that splits the first lines most consistently. */
export function detectDelimiter(text: string): CrmImportDelimiter {
    let best: CrmImportDelimiter = ',';
    let bestScore = -1;
    for (const d of CRM_IMPORT_DELIMITERS) {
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

/**
 * Read an import file. `encoding` and `delimiter` override the detection;
 * an overriding encoding the bytes cannot be (not UTF-8 when UTF-8 is named)
 * is refused rather than read with replacement characters.
 */
export function readImportFile(
    bytes: Uint8Array,
    options: { encoding?: CrmImportEncoding; delimiter?: CrmImportDelimiter } = {},
): CrmImportFileResult {
    if (bytes.length === 0) return { ok: false, reason: 'CRM_IMPORT_FILE_EMPTY' };
    if (bytes.length > CRM_IMPORT_LIMITS.maxBytes) return { ok: false, reason: 'CRM_IMPORT_FILE_TOO_LARGE' };

    const detected = detectEncoding(bytes);
    const encoding = options.encoding ?? detected.encoding;
    const certain = options.encoding ? true : detected.certain;
    const text = decode(bytes, encoding, options.encoding ? bomLengthFor(bytes, encoding) : detected.bomLength);
    if (text === null) return { ok: false, reason: 'CRM_IMPORT_ENCODING_MISMATCH' };
    // A NUL is binary content (a spreadsheet saved as .xlsx, an image).
    if (text.includes('\u0000')) return { ok: false, reason: 'CRM_IMPORT_FILE_NOT_TEXT' };

    const delimiter = options.delimiter ?? detectDelimiter(text);
    const parsed = parseDelimited(text, delimiter);
    if (parsed === null) return { ok: false, reason: 'CRM_IMPORT_UNTERMINATED_QUOTE' };
    if (parsed.length === 0) return { ok: false, reason: 'CRM_IMPORT_FILE_EMPTY' };

    const [headerRow, ...rows] = parsed;
    const headers = headerRow.cells.map((h) => h.trim());
    while (headers.length > 0 && headers[headers.length - 1] === '') headers.pop();
    // Leading blank lines are dropped above, so the header row names at
    // least one column; a column with no name between named ones cannot be
    // shown in the mapping, so the file is refused rather than guessed at.
    if (headers.length === 0 || headers.some((h) => h === '')) {
        return { ok: false, reason: 'CRM_IMPORT_HEADER_EMPTY' };
    }
    if (headers.length > CRM_IMPORT_LIMITS.maxColumns) return { ok: false, reason: 'CRM_IMPORT_TOO_MANY_COLUMNS' };
    if (rows.length === 0) return { ok: false, reason: 'CRM_IMPORT_NO_ROWS' };
    if (rows.length > CRM_IMPORT_LIMITS.maxRows) return { ok: false, reason: 'CRM_IMPORT_TOO_MANY_ROWS' };

    return { ok: true, file: { encoding, encodingCertain: certain, delimiter, headers, rows } };
}
