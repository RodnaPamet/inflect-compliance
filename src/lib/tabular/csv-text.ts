/**
 * Reading delimited text: its encoding, its delimiter and its records. Bytes
 * or text in, rows out; no I/O and no Node built-in.
 *
 * The rules, which began as the PM module's CSV import reader
 * (`src/lib/pm/import/csv-file.ts`, which now reads through this file with its
 * own limits and refusal codes):
 *
 * - ENCODING. A byte-order mark decides (UTF-8, UTF-16 LE or BE). Without one,
 *   strict UTF-8 is tried first; bytes that are not valid UTF-8 are read as a
 *   single-byte code page: windows-1251 (Cyrillic) when most of the high bytes
 *   sit in runs, windows-1252 (Western) when they sit alone. That guess is
 *   marked as one (`certain: false`), for a person to confirm.
 * - QUOTES. RFC 4180: a quoted cell may hold the delimiter, a doubled quote and
 *   line breaks. A quote inside an unquoted cell is a character like any other.
 * - LINES. Each row carries the line it STARTS on. A row of blank cells is no
 *   row, and its line still counts.
 */
import type { TabularIssue, TabularRow } from './types';

export const CSV_ENCODINGS = ['utf-8', 'utf-16le', 'utf-16be', 'windows-1251', 'windows-1252'] as const;
export type CsvEncoding = (typeof CSV_ENCODINGS)[number];

export const CSV_DELIMITERS = ['\t', ';', '|', ','] as const;
export type CsvDelimiter = (typeof CSV_DELIMITERS)[number];

const QUOTE = 34;
const CR = 13;
const LF = 10;

// ─── Encoding ───

/** The byte-order mark at the start of `bytes`, if any. */
function bomOf(bytes: Uint8Array): { encoding: CsvEncoding; bomLength: number } | null {
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return { encoding: 'utf-8', bomLength: 3 };
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return { encoding: 'utf-16le', bomLength: 2 };
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return { encoding: 'utf-16be', bomLength: 2 };
    return null;
}

/** Whether bytes read in chunks are UTF-8, how much of them is, and where they stop being it. */
class Utf8Check {
    /** Characters of two bytes or more. */
    valid = 0;
    /** Bytes, or cut characters, that UTF-8 does not have. */
    broken = 0;
    brokenLine = 0;
    private feeds = 0;
    private returns = 0;
    /** Bytes the character being read still needs, and what the next may be. */
    private need = 0;
    private low = 0x80;
    private high = 0xbf;

    push(chunk: Uint8Array): void {
        for (let i = 0; i < chunk.length; i++) {
            const b = chunk[i]!;
            if (this.need > 0) {
                if (b >= this.low && b <= this.high) {
                    this.low = 0x80;
                    this.high = 0xbf;
                    if (--this.need === 0) this.valid++;
                    continue;
                }
                this.end();
            }
            if (b < 0x80) {
                if (b === LF) this.feeds++;
                else if (b === CR) this.returns++;
            } else if (b >= 0xc2 && b <= 0xf4) {
                this.need = b < 0xe0 ? 1 : b < 0xf0 ? 2 : 3;
                // No longer form than needed, no half of a pair, nothing past U+10FFFF.
                this.low = b === 0xe0 ? 0xa0 : b === 0xf0 ? 0x90 : 0x80;
                this.high = b === 0xed ? 0x9f : b === 0xf4 ? 0x8f : 0xbf;
            } else this.fail();
        }
    }

    /** The bytes are over, or the next one belongs to no character begun. */
    end(): void {
        if (this.need > 0) this.fail();
        this.need = 0;
    }

    private fail(): void {
        // An old Mac file ends its lines with `\r` alone.
        if (this.broken++ === 0) this.brokenLine = 1 + (this.feeds || this.returns);
    }
}

/**
 * The encoding of a file read in chunks: feed every chunk in order, then ask
 * `result()`. It takes the whole file, because one Cyrillic name on the last
 * line is what tells a windows-1251 file from UTF-8.
 */
export class EncodingSniffer {
    private head: Uint8Array | null = null;
    private readonly utf8 = new Utf8Check();
    private high = 0;
    private inRuns = 0;
    private run = 0;
    private bytes = 0;

    push(chunk: Uint8Array): void {
        if (this.head === null) this.head = Uint8Array.from(chunk.subarray(0, 3));
        else if (this.head.length < 3) {
            const joined = new Uint8Array(Math.min(3, this.head.length + chunk.length));
            joined.set(this.head);
            joined.set(chunk.subarray(0, joined.length - this.head.length), this.head.length);
            this.head = joined;
        }
        this.bytes += chunk.length;
        this.utf8.push(chunk);
        // In windows-1251 every Cyrillic letter is a byte of 0xC0 or more, so a
        // Bulgarian word is a RUN of high bytes; in windows-1252 an accented
        // letter sits alone between ASCII letters ("Café", "Müller").
        for (let i = 0; i < chunk.length; i++) {
            if (chunk[i]! >= 0xc0) {
                this.high++;
                this.run++;
            } else if (this.run > 0) {
                if (this.run >= 2) this.inRuns += this.run;
                this.run = 0;
            }
        }
    }

    result(): { encoding: CsvEncoding; bomLength: number; certain: boolean; bytes: number } {
        const bom = this.head ? bomOf(this.head) : null;
        if (bom) return { ...bom, certain: true, bytes: this.bytes };
        this.utf8.end();
        if (this.utf8.broken === 0) return { encoding: 'utf-8', bomLength: 0, certain: true, bytes: this.bytes };
        const inRuns = this.run >= 2 ? this.inRuns + this.run : this.inRuns;
        const cyrillic = this.high > 0 && inRuns / this.high >= 0.5;
        return { encoding: cyrillic ? 'windows-1251' : 'windows-1252', bomLength: 0, certain: false, bytes: this.bytes };
    }

    /**
     * Where the bytes stop being UTF-8, or null when they are UTF-8 throughout.
     * `mostly`: they are a UTF-8 file with damage in it, not another encoding.
     * `result()` still names a code page for one, as it always has; reading a
     * large file of Cyrillic in that because one cell was cut in half would
     * garble every name in it.
     */
    utf8Damage(): { line: number; mostly: boolean } | null {
        this.utf8.end();
        const { broken, valid, brokenLine } = this.utf8;
        // In either code page a letter is hardly ever followed by the byte that
        // would make the two of them a UTF-8 character.
        return broken === 0 ? null : { line: brokenLine, mostly: valid > 2 * broken };
    }
}

/**
 * How many line ends come before the first damaged character of `piece`, a
 * piece from the middle of a UTF-8 file. `before` is the end of the piece in
 * front of it, because a character may start there. Null when none is found.
 */
export function linesBeforeDamage(before: Uint8Array, piece: Uint8Array): number | null {
    const joined = new Uint8Array(before.length + piece.length);
    joined.set(before);
    joined.set(piece, before.length);
    // `before` was read already, so what it starts with is the rest of a good character.
    let from = 0;
    while (from < before.length && (joined[from]! & 0xc0) === 0x80) from++;
    const check = new Utf8Check();
    check.push(joined.subarray(from));
    check.end();
    const lineEnd = joined.includes(LF) ? LF : CR;
    return check.broken === 0 ? null : check.brokenLine - 1 - before.filter((byte) => byte === lineEnd).length;
}

/** The encoding of `bytes` held whole, and how many leading bytes are its byte-order mark. */
export function detectEncoding(bytes: Uint8Array): { encoding: CsvEncoding; bomLength: number; certain: boolean } {
    const sniffer = new EncodingSniffer();
    sniffer.push(bytes);
    const { encoding, bomLength, certain } = sniffer.result();
    return { encoding, bomLength, certain };
}

// ─── Records ───

/** Absent, nothing is bounded and nothing is reported: what the caller's own checks are for. */
export interface CsvRowReaderLimits {
    /** A longer cell is cut here and reported `CELL_TOO_LONG`. */
    maxCellChars?: number;
    /** Cells past this one are dropped; a filled one is reported `ROW_TOO_LONG`. */
    maxColumns?: number;
    /** Cells past this many characters in one row are emptied and reported `ROW_TOO_LARGE`. */
    maxRowChars?: number;
    /** Report text after a closing quote (`TEXT_AFTER_QUOTE`). */
    reportTextAfterQuote?: boolean;
}

/**
 * `a + b` as one flat string. Written as a plain sum in the function that then
 * reads it character by character, V8 kept the two halves apart and joined the
 * same 64 KB again at every read: a worksheet that takes five seconds took
 * eighty. `join` writes the string out once.
 */
export function flatText(a: string, b: string): string {
    return a === '' ? b : [a, b].join('');
}

/**
 * Records from text that arrives in pieces. `push` returns the ones completed
 * so far; `end` the last one, or null when a quote is never closed. A character
 * that could pair with the next piece (`"` inside quotes, `\r`) waits for it.
 *
 * With limits it holds at most one row of `maxRowChars`, whatever the text: a
 * quote that never closes runs to the end of the file and is still named.
 */
export class CsvRowReader {
    private cells: string[] = [];
    private cell = '';
    private inQuotes = false;
    private afterQuote = false;
    private line = 1;
    private rowLine = 1;
    private quoteLine = 1;
    private rowChars = 0;
    private cellCount = 0;
    private cellStarted = false;
    private cellCut = false;
    private issues: TabularIssue[] = [];
    private pending = '';

    private readonly delimiterCode: number;
    private readonly maxCellChars: number;
    private readonly maxColumns: number;
    private readonly maxRowChars: number;
    private readonly reportTextAfterQuote: boolean;

    constructor(delimiter: CsvDelimiter, limits: CsvRowReaderLimits = {}) {
        this.delimiterCode = delimiter.charCodeAt(0);
        this.maxCellChars = limits.maxCellChars ?? Infinity;
        this.maxColumns = limits.maxColumns ?? Infinity;
        this.maxRowChars = limits.maxRowChars ?? Infinity;
        this.reportTextAfterQuote = limits.reportTextAfterQuote ?? false;
    }

    /** The line the text read so far has reached. */
    get currentLine(): number {
        return this.line;
    }

    /** The line the last opened quote is on: where to look when `end` answers null. */
    get openQuoteLine(): number {
        return this.quoteLine;
    }

    push(piece: string): TabularRow[] {
        const text = flatText(this.pending, piece);
        this.pending = '';
        const out: TabularRow[] = [];
        const length = text.length;
        const delimiter = this.delimiterCode;
        let i = 0;
        while (i < length) {
            if (this.inQuotes) {
                let to = i;
                for (let at = 0; to < length; to++) {
                    at = text.charCodeAt(to);
                    if (at === QUOTE) break;
                    if (at === LF) this.line++;
                }
                const close = to === length ? -1 : to;
                if (to > i) this.append(text.slice(i, to));
                if (close === -1) break;
                if (close === length - 1) {
                    this.pending = '"';
                    break;
                }
                if (text.charCodeAt(close + 1) === QUOTE) {
                    this.append('"');
                    i = close + 2;
                } else {
                    this.inQuotes = false;
                    this.afterQuote = true;
                    i = close + 1;
                }
                continue;
            }
            const ch = text.charCodeAt(i);
            if (ch === QUOTE && !this.cellStarted) {
                this.inQuotes = true;
                this.cellStarted = true;
                this.quoteLine = this.line;
                i++;
                continue;
            }
            let j = i;
            let at = ch;
            while (at !== delimiter && at !== CR && at !== LF) {
                j++;
                if (j === length) break;
                at = text.charCodeAt(j);
            }
            if (j > i) {
                const run = text.slice(i, j);
                if (this.afterQuote && this.reportTextAfterQuote && this.cellCount < this.maxColumns && run.trim() !== '') {
                    this.issues.push({ code: 'TEXT_AFTER_QUOTE', column: this.cellCount + 1 });
                    this.afterQuote = false;
                }
                this.append(run);
                this.cellStarted = true;
            }
            if (j === length) break;
            if (at === delimiter) {
                this.endCell();
                i = j + 1;
                continue;
            }
            if (at === CR && j === length - 1) {
                this.pending = '\r';
                break;
            }
            this.endCell();
            this.endRow(out);
            this.line++;
            this.rowLine = this.line;
            i = at === CR && text.charCodeAt(j + 1) === LF ? j + 2 : j + 1;
        }
        return out;
    }

    end(): TabularRow[] | null {
        const out: TabularRow[] = [];
        if (this.pending === '\r') {
            this.pending = '';
            out.push(...this.push('\n'));
        } else if (this.pending === '"') {
            // A closing quote at the very end of the text.
            this.pending = '';
            this.inQuotes = false;
        }
        if (this.inQuotes) return null;
        if (this.cellStarted || this.cellCount > 0) {
            this.endCell();
            this.endRow(out);
        }
        return out;
    }

    private append(run: string): void {
        const room = this.maxCellChars - this.cell.length;
        if (run.length <= room) {
            this.cell = this.cell === '' ? run : this.cell + run;
            return;
        }
        if (room > 0) this.cell += run.slice(0, room);
        this.cellCut = true;
    }

    private endCell(): void {
        this.cellCount++;
        if (this.cellCount > this.maxColumns) {
            if (this.cell.trim() !== '') this.report('ROW_TOO_LONG', this.cellCount);
        } else {
            this.rowChars += this.cell.length;
            if (this.rowChars > this.maxRowChars) {
                if (this.cell !== '') this.report('ROW_TOO_LARGE');
                this.cells.push('');
            } else {
                this.cells.push(this.cell);
                if (this.cellCut) this.issues.push({ code: 'CELL_TOO_LONG', column: this.cellCount });
            }
        }
        this.cell = '';
        this.cellStarted = false;
        this.cellCut = false;
        this.afterQuote = false;
    }

    /** Once a row, however many cells it is true of. */
    private report(code: TabularIssue['code'], column?: number): void {
        if (this.issues.some((i) => i.code === code)) return;
        this.issues.push(column === undefined ? { code } : { code, column });
    }

    private endRow(out: TabularRow[]): void {
        // A blank line is no row.
        if (this.issues.length > 0) out.push({ line: this.rowLine, cells: this.cells, issues: this.issues });
        else if (this.cells.some((c) => c.trim().length > 0)) out.push({ line: this.rowLine, cells: this.cells });
        this.cells = [];
        this.issues = [];
        this.rowChars = 0;
        this.cellCount = 0;
    }
}

/** Split text held whole into records; null when a quote is never closed. */
export function parseDelimited(text: string, delimiter: CsvDelimiter, limits: CsvRowReaderLimits = {}): TabularRow[] | null {
    const reader = new CsvRowReader(delimiter, limits);
    const rows = reader.push(text);
    const last = reader.end();
    if (last === null) return null;
    rows.push(...last);
    return rows;
}

// ─── Delimiter ───

/** Rows of the sample that are looked at. */
const SAMPLE_ROWS = 50;

/**
 * Which character separates the cells, from the start of a file: the one that
 * splits most of the first rows into the same number of cells (two or more).
 *
 * On a tie the order of `CSV_DELIMITERS` decides, the comma last: a Bulgarian
 * file separated by semicolons has a comma in every amount, so both split its
 * rows evenly, while a comma-separated file with a semicolon in every row is
 * rare. `certain` is false on a tie, and when most rows did not split at all.
 *
 * `sep=;` on a first line of its own, which Excel writes and reads, names the
 * delimiter outright.
 */
export function detectDelimiter(head: string, wholeFile: boolean): { delimiter: CsvDelimiter; certain: boolean; separatorLine: boolean } {
    const named = /^"?sep=([\t;|,])"?\r?\n/i.exec(head);
    if (named) return { delimiter: named[1] as CsvDelimiter, certain: true, separatorLine: true };

    let best = { delimiter: ',' as CsvDelimiter, even: 0, rows: 0 };
    let tied = false;
    for (const delimiter of CSV_DELIMITERS) {
        const reader = new CsvRowReader(delimiter, { maxCellChars: 1_000 });
        const rows = reader.push(head);
        // The last row of a cut sample is cut too.
        if (wholeFile || rows.length === 0) rows.push(...(reader.end() ?? []));
        const sample = rows.slice(0, SAMPLE_ROWS);
        const widths = new Map<number, number>();
        for (const { cells } of sample) if (cells.length > 1) widths.set(cells.length, (widths.get(cells.length) ?? 0) + 1);
        const even = Math.max(0, ...widths.values());
        if (even > best.even) {
            best = { delimiter, even, rows: sample.length };
            tied = false;
        } else if (even > 0 && even === best.even) tied = true;
    }
    return { delimiter: best.delimiter, certain: !tied && best.even * 2 > best.rows, separatorLine: false };
}
