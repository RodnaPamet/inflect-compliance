/**
 * Reading a CSV import file (Islestone module A39a; Islestone's
 * `src/lib/import/csv-file.ts`, sub-phase 5.5a, same licensor; its owner
 * decision 739). Pure: bytes or text in, a header and numbered rows out, or
 * one named refusal. No I/O, no database.
 *
 * The CRM's importer reads its files the same way (`src/lib/crm/import-file.ts`),
 * with its own limits; this one is the module's own because a file here is up
 * to 10 MB: an incremental reader (`CsvRowReader`, fed by a streaming
 * `TextDecoder`) and a streaming encoding guess (`EncodingSniffer`), so a file
 * is never held whole. A property test holds the incremental reader equal to
 * `parseDelimited`.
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

/** The byte-order mark at the start of `bytes`, if any. */
function bomOf(bytes: Uint8Array): { encoding: ImportCsvEncoding; bomLength: number } | null {
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return { encoding: 'utf-8', bomLength: 3 };
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return { encoding: 'utf-16le', bomLength: 2 };
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return { encoding: 'utf-16be', bomLength: 2 };
    return null;
}

/** The single-byte code page by the source's rule: high bytes mostly in runs are Cyrillic. */
function codePageOf(high: number, inRuns: number): ImportCsvEncoding {
    return high > 0 && inRuns / high >= 0.5 ? 'windows-1251' : 'windows-1252';
}

/** The encoding of `bytes`, and how many leading bytes are its byte-order mark. */
export function detectEncoding(bytes: Uint8Array): { encoding: ImportCsvEncoding; bomLength: number; certain: boolean } {
    const bom = bomOf(bytes);
    if (bom) return { ...bom, certain: true };
    try {
        new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        return { encoding: 'utf-8', bomLength: 0, certain: true };
    } catch {
        // Not UTF-8: a single-byte code page. In windows-1251 every Cyrillic
        // letter is a byte of 0xC0 or more, so a Bulgarian word is a RUN of
        // high bytes; in windows-1252 an accented letter sits alone between
        // ASCII letters ("Café", "Müller").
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
        return { encoding: codePageOf(high, inRuns), bomLength: 0, certain: false };
    }
}

/**
 * The same guess over a file read in chunks (Islestone's addition): feed every
 * chunk in order, then ask `result()`. Equal to `detectEncoding` over the
 * whole file (`tests/unit/pm/import-csv-file.test.ts`).
 */
export class EncodingSniffer {
    private head: Uint8Array | null = null;
    private readonly utf8 = new TextDecoder('utf-8', { fatal: true });
    private validUtf8 = true;
    private high = 0;
    private inRuns = 0;
    private run = 0;
    private bytes = 0;

    push(chunk: Uint8Array): void {
        if (this.head === null) this.head = chunk.subarray(0, 3);
        else if (this.head.length < 3) {
            const joined = new Uint8Array(Math.min(3, this.head.length + chunk.length));
            joined.set(this.head);
            joined.set(chunk.subarray(0, joined.length - this.head.length), this.head.length);
            this.head = joined;
        }
        this.bytes += chunk.length;
        if (this.validUtf8) {
            try {
                this.utf8.decode(chunk, { stream: true });
            } catch {
                this.validUtf8 = false;
            }
        }
        for (const b of chunk) {
            if (b >= 0xc0) {
                this.high++;
                this.run++;
                continue;
            }
            if (this.run >= 2) this.inRuns += this.run;
            this.run = 0;
        }
    }

    result(): { encoding: ImportCsvEncoding; bomLength: number; certain: boolean; bytes: number } {
        const bom = this.head ? bomOf(this.head) : null;
        if (bom) return { ...bom, certain: true, bytes: this.bytes };
        if (this.validUtf8) {
            try {
                this.utf8.decode();
            } catch {
                this.validUtf8 = false;
            }
        }
        if (this.validUtf8) return { encoding: 'utf-8', bomLength: 0, certain: true, bytes: this.bytes };
        const inRuns = this.run >= 2 ? this.inRuns + this.run : this.inRuns;
        return { encoding: codePageOf(this.high, inRuns), bomLength: 0, certain: false, bytes: this.bytes };
    }
}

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

/** Split text into records; null when a quote is never closed. */
export function parseDelimited(text: string, delimiter: ImportCsvDelimiter): ImportCsvRow[] | null {
    const rows: ImportCsvRow[] = [];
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

/**
 * `parseDelimited` over text that arrives in pieces (Islestone's addition).
 * `push` returns the records completed so far; `end` the last one, or null
 * when a quote is never closed. A blank line is no row, as in the source. A
 * character that could pair with the next piece (`"` inside quotes, `\r`)
 * waits for it.
 */
export class CsvRowReader {
    private cells: string[] = [];
    private cell = '';
    private inQuotes = false;
    private line = 1;
    private rowLine = 1;
    private cellStarted = false;
    private pending = '';

    constructor(private readonly delimiter: ImportCsvDelimiter) {}

    private emit(out: ImportCsvRow[], cells: string[], line: number): void {
        if (cells.some((c) => c.trim().length > 0)) out.push({ line, cells });
    }

    push(piece: string): ImportCsvRow[] {
        const text = this.pending + piece;
        this.pending = '';
        const out: ImportCsvRow[] = [];
        const d = this.delimiter;
        for (let i = 0; i < text.length; i++) {
            const ch = text[i];
            const last = i === text.length - 1;
            if (this.inQuotes) {
                if (ch === '"') {
                    if (last) {
                        this.pending = '"';
                        break;
                    }
                    if (text[i + 1] === '"') {
                        this.cell += '"';
                        i++;
                    } else {
                        this.inQuotes = false;
                    }
                } else {
                    if (ch === '\n') this.line++;
                    this.cell += ch;
                }
                continue;
            }
            if (ch === '"' && !this.cellStarted) {
                this.inQuotes = true;
                this.cellStarted = true;
            } else if (ch === d) {
                this.cells.push(this.cell);
                this.cell = '';
                this.cellStarted = false;
            } else if (ch === '\r' || ch === '\n') {
                if (ch === '\r' && last) {
                    this.pending = '\r';
                    break;
                }
                if (ch === '\r' && text[i + 1] === '\n') i++;
                this.cells.push(this.cell);
                this.emit(out, this.cells, this.rowLine);
                this.cells = [];
                this.cell = '';
                this.cellStarted = false;
                this.line++;
                this.rowLine = this.line;
            } else {
                this.cell += ch;
                this.cellStarted = true;
            }
        }
        return out;
    }

    end(): ImportCsvRow[] | null {
        const out: ImportCsvRow[] = [];
        if (this.pending === '\r') {
            this.pending = '';
            out.push(...this.push('\n'));
        } else if (this.pending === '"') {
            // A closing quote at the very end of the text.
            this.pending = '';
            this.inQuotes = false;
        }
        if (this.inQuotes) return null;
        if (this.cellStarted || this.cells.length > 0 || this.cell.length > 0) {
            this.cells.push(this.cell);
            this.emit(out, this.cells, this.rowLine);
        }
        this.cells = [];
        this.cell = '';
        this.cellStarted = false;
        return out;
    }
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
