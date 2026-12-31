/**
 * An .xlsx workbook, read row by row.
 *
 * What it takes from the file is what the file says: a formula's stored value,
 * never its formula; a merged cell where it was written; a hidden row like any
 * other, marked. It opens the workbook, its relationships, its styles, its
 * shared text and the one sheet asked for. Macros, pictures, connections and
 * external links are never opened, and a relationship that points outside the
 * package is not followed.
 */
import type { FileHandle } from 'node:fs/promises';

import { eventLoopTurns } from './bytes';
import { RowGate, rowsOf, TabularRefusal, type TabularCellType, type TabularIssue, type TabularLimits, type TabularRow, type TabularRows, type TabularRowsOptions } from './types';
import { withoutTrailingZeros } from './values';
import { attribute, prefixedAttribute, XmlStream, type XmlHandler } from './xml';
import { ZipFile, type ZipEntry } from './zip';

export interface TabularSheet {
    /** 0-based, in the workbook's order. */
    index: number;
    /** Null for a CSV file, which has no name of its own. */
    name: string | null;
    hidden: boolean;
}

const damaged = () => new TabularRefusal('TABULAR_WORKBOOK_DAMAGED');

/** What a sheet can hold; a file saying more was not written by a spreadsheet. */
const MAX_SHEET_ROWS = 1_048_576;
const MAX_SHEET_COLUMNS = 16_384;
/** Items of a kind in the small parts: relationships, sheets, styles, formats. */
const MAX_SMALL_ITEMS = 100_000;

// ─── Parts ───

async function parsePart(zip: ZipFile, entry: ZipEntry, handler: XmlHandler): Promise<void> {
    for await (const _ of parsePieces(zip, entry, handler));
}

/** Feeds a part through the XML reader, pausing after each piece. */
async function* parsePieces(zip: ZipFile, entry: ZipEntry, handler: XmlHandler): AsyncGenerator<void> {
    // UTF-8 only: every spreadsheet writes it, and a second encoding is how a
    // declaration gets past a reader that looks for one.
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const decode = (piece?: Buffer) => {
        try {
            return piece ? decoder.decode(piece, { stream: true }) : decoder.decode();
        } catch {
            throw damaged();
        }
    };
    const xml = new XmlStream(handler);
    const turn = eventLoopTurns();
    for await (const piece of zip.read(entry)) {
        xml.push(decode(piece));
        yield;
        await turn();
    }
    xml.push(decode());
    xml.end();
    yield;
}

const nothing = () => {};

interface Relationship {
    type: string;
    /** A part name, or null when it points outside the package. */
    target: string | null;
}

/** The part a relationship points at, from the part it belongs to. */
function resolveTarget(from: string, target: string): string {
    const parts = target.startsWith('/') ? [] : from.split('/').slice(0, -1);
    for (const part of target.split('/')) {
        if (part === '..') parts.pop();
        else if (part !== '' && part !== '.') parts.push(part);
    }
    return parts.join('/');
}

async function readRelationships(zip: ZipFile, of: string): Promise<Map<string, Relationship>> {
    const slash = of.lastIndexOf('/') + 1;
    const entry = zip.find(`${of.slice(0, slash)}_rels/${of.slice(slash)}.rels`);
    const found = new Map<string, Relationship>();
    if (!entry) return found;
    await parsePart(zip, entry, {
        open(name, tag) {
            if (name !== 'Relationship') return;
            if (found.size >= MAX_SMALL_ITEMS) throw damaged();
            const target = attribute(tag, 'Target') ?? '';
            // The last word of the type: the strict and the usual form differ before it.
            const type = (attribute(tag, 'Type') ?? '').split('/').pop()!;
            const external = attribute(tag, 'TargetMode') === 'External';
            found.set(attribute(tag, 'Id') ?? '', { type, target: external ? null : resolveTarget(of, target) });
        },
        close: nothing,
        text: nothing,
    });
    return found;
}

const isTrue = (value: string | undefined) => value === '1' || value === 'true';

/** Whether a number format shows a day rather than a time or an amount. Built-in formats have a number only. */
export function isDayFormat(id: number, code: string | undefined): boolean {
    if (code === undefined) return (id >= 14 && id <= 17) || id === 22 || (id >= 27 && id <= 31) || id === 36 || (id >= 50 && id <= 54) || id === 57 || id === 58;
    const shown = code
        .split(';')[0]!
        .replace(/"[^"]*"?/g, '')
        .replace(/\\.|_.|\*./g, '')
        .replace(/\[[^\]]*\]?/g, (part) => (/^\[(?:h+|m+|s+)\]$/i.test(part) ? 'h' : ''))
        .toLowerCase()
        .replace(/s\.0+/g, 's');
    // `#,##0.00 USD`: a day has no digit placeholders.
    if (/[#0?]|general/.test(shown)) return false;
    if (/[yd]/.test(shown)) return true;
    // An `m` beside hours or seconds is minutes.
    return shown.includes('m') && !/[hs]/.test(shown);
}

/** `00000`: the digits a whole number is shown with, or 0. */
function zerosOf(code: string | undefined): number {
    return code !== undefined && /^0{2,30}(?:;.*)?$/.test(code) ? code.split(';')[0]!.length : 0;
}

/** By style number, whether its cells are days, and how many digits it fills a number up to. */
async function readCellStyles(zip: ZipFile, entry: ZipEntry | undefined): Promise<{ day: boolean; zeros: number }[]> {
    const styles: { day: boolean; zeros: number }[] = [];
    if (!entry) return styles;
    const formats = new Map<number, string>();
    let inCellFormats = false;
    await parsePart(zip, entry, {
        open(name, tag) {
            if (name === 'numFmt') {
                if (formats.size >= MAX_SMALL_ITEMS) throw damaged();
                formats.set(Number(attribute(tag, 'numFmtId')), attribute(tag, 'formatCode') ?? '');
            } else if (name === 'cellXfs') inCellFormats = true;
            else if (name === 'xf' && inCellFormats) {
                if (styles.length >= MAX_SMALL_ITEMS) throw damaged();
                const id = Number(attribute(tag, 'numFmtId') ?? '0');
                styles.push({ day: isDayFormat(id, formats.get(id)), zeros: zerosOf(formats.get(id)) });
            }
        },
        close(name) {
            if (name === 'cellXfs') inCellFormats = false;
        },
        text: nothing,
    });
    return styles;
}

// ─── Text ───

/** Spreadsheets write a character XML cannot hold as `_x000D_`. */
function unescapeText(text: string): string {
    if (!text.includes('_x')) return text;
    return text.replace(/_x([0-9A-Fa-f]{4})_/g, (whole, hex: string) => {
        const code = parseInt(hex, 16);
        // Left as written: a control character or half a pair is nothing a table can store.
        if ((code < 32 && code !== 9 && code !== 10 && code !== 13) || (code >= 0xd800 && code <= 0xdfff)) return whole;
        return String.fromCharCode(code);
    });
}

const SEGMENT_BYTES = 4 * 1024 * 1024;
const INDEX_ITEMS = 64 * 1024;
/** What the first of each starts with; it doubles until it is a whole one. */
const FIRST_SEGMENT_BYTES = 16 * 1024;
const FIRST_INDEX_ITEMS = 256;
const CUT = 0x80000000;

/**
 * A workbook's shared text, packed as UTF-8 in buffers outside the JavaScript
 * heap: a hundred thousand names as strings would cost several times their
 * length, and their bytes are what the limit has to count.
 */
export class SharedStrings {
    private readonly segments: Buffer[] = [];
    /** Of the last segment, counted as if there were a full one before the first. */
    private used = SEGMENT_BYTES;
    /** Where each text starts: its segment, then its place in it. */
    private readonly index: Uint32Array[] = [];
    private count = 0;
    private bytes = 0;

    constructor(private readonly maxBytes: number) {}

    get size(): number {
        return this.count;
    }

    add(text: string, cut: boolean): void {
        const length = Buffer.byteLength(text);
        const needed = length + 4;
        this.bytes += needed + 4;
        if (this.bytes > this.maxBytes || needed > SEGMENT_BYTES) throw new TabularRefusal('TABULAR_SHARED_STRINGS_TOO_LARGE', { limit: this.maxBytes });
        if (this.used + needed > SEGMENT_BYTES) {
            this.segments.push(Buffer.allocUnsafeSlow(this.segments.length === 0 ? FIRST_SEGMENT_BYTES : SEGMENT_BYTES));
            this.used = 0;
        }
        const segment = this.segmentWithRoomFor(this.used + needed);
        this.indexWithRoomFor(this.count % INDEX_ITEMS)[this.count % INDEX_ITEMS] = (this.segments.length - 1) * SEGMENT_BYTES + this.used;
        segment.writeUInt32LE((cut ? length | CUT : length) >>> 0, this.used);
        segment.write(text, this.used + 4);
        this.used += needed;
        this.count++;
    }

    /**
     * The last segment, at least `bytes` long. Most workbooks hold a few names,
     * and a whole segment for each one opened makes the process collect its
     * entire heap every sixteen files: V8 counts this memory apart.
     */
    private segmentWithRoomFor(bytes: number): Buffer {
        const last = this.segments[this.segments.length - 1]!;
        if (bytes <= last.length) return last;
        let size = last.length;
        while (size < bytes) size *= 2;
        const grown = Buffer.allocUnsafeSlow(Math.min(size, SEGMENT_BYTES));
        last.copy(grown, 0, 0, this.used);
        this.segments[this.segments.length - 1] = grown;
        return grown;
    }

    /** The index that holds item `at` of it, made or grown when it is not there yet. */
    private indexWithRoomFor(at: number): Uint32Array {
        if (at === 0) this.index.push(new Uint32Array(this.index.length === 0 ? FIRST_INDEX_ITEMS : INDEX_ITEMS));
        const last = this.index[this.index.length - 1]!;
        if (at < last.length) return last;
        const grown = new Uint32Array(last.length * 2);
        grown.set(last);
        this.index[this.index.length - 1] = grown;
        return grown;
    }

    get(at: number): { text: string; cut: boolean } | undefined {
        if (!(at >= 0 && at < this.count)) return undefined;
        const place = this.index[Math.floor(at / INDEX_ITEMS)]![at % INDEX_ITEMS]!;
        const segment = this.segments[Math.floor(place / SEGMENT_BYTES)]!;
        const start = place % SEGMENT_BYTES;
        const length = segment.readUInt32LE(start);
        const bytes = length & 0x7fffffff;
        return { text: segment.toString('utf8', start + 4, start + 4 + bytes), cut: length >= CUT };
    }
}

/** Text that stops growing at a limit and says so. */
class BoundedText {
    value = '';
    cut = false;
    constructor(private readonly max: number) {}
    add(piece: string): void {
        const room = this.max - this.value.length;
        if (piece.length <= room) this.value = this.value === '' ? piece : this.value + piece;
        else {
            if (room > 0) this.value += piece.slice(0, room);
            this.cut = true;
        }
    }
    clear(): void {
        this.value = '';
        this.cut = false;
    }
}

async function readSharedStrings(zip: ZipFile, entry: ZipEntry | undefined, limits: TabularLimits): Promise<SharedStrings> {
    const strings = new SharedStrings(limits.maxSharedStringBytes);
    if (!entry) return strings;
    const text = new BoundedText(limits.maxCellChars);
    let inText = false;
    let inPhonetic = false;
    await parsePart(zip, entry, {
        open(name) {
            if (name === 'si') text.clear();
            // The reading aid of an East Asian name repeats its text.
            else if (name === 'rPh') inPhonetic = true;
            else if (name === 't') inText = !inPhonetic;
        },
        close(name) {
            if (name === 'si') strings.add(unescapeText(text.value), text.cut);
            else if (name === 'rPh') inPhonetic = false;
            else if (name === 't') inText = false;
        },
        text(piece) {
            if (inText) text.add(piece);
        },
    });
    return strings;
}

// ─── Values ───

/**
 * A stored number as plain decimal text, digit by digit; null when it is not
 * one. No floating point is involved.
 *
 * A whole number keeps every digit, also when it is written `1.23E+15` or
 * `123.0`: it may be a document or a barcode. A fraction is held to 15
 * significant digits, which is what a spreadsheet keeps of what a person typed:
 * Excel stores 1.1 as `1.1000000000000001`, and the last two digits are how the
 * binary number prints, not something anybody entered.
 *
 * With exactly 16 digits it can be either, `0.7999999999999999` or
 * `1234567890.123456`. Rounding off a print leaves a much shorter number, and
 * rounding off a real digit does not; only the first is done.
 */
export function plainDecimal(stored: string): string | null {
    const m = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d{1,4}))?$/.exec(stored);
    if (!m || (m[2] === '' && !m[3])) return null;
    const exponent = m[4] ? parseInt(m[4], 10) : 0;
    if (Math.abs(exponent) > 400) return null;
    const fraction = m[3] ?? '';
    let digits = (m[2] + fraction).replace(/^0+/, '');
    if (digits === '') return '0';
    /** Digits before the decimal point; may be negative or past the end. */
    let point = digits.length - fraction.length + exponent;
    digits = withoutTrailingZeros(digits);
    if (digits.length > 15 && point < digits.length) {
        const up = digits.charCodeAt(15) >= 53;
        const rounded = (BigInt(digits.slice(0, 15)) + BigInt(up ? 1 : 0)).toString();
        const shorter = withoutTrailingZeros(rounded);
        if (digits.length > 16 || shorter.length <= 12) {
            digits = shorter;
            if (rounded.length > 15) point++;
        }
    }
    let whole: string;
    let rest: string;
    if (point <= 0) {
        whole = '0';
        rest = '0'.repeat(-point) + digits;
    } else {
        whole = digits.slice(0, point).padEnd(point, '0');
        rest = digits.slice(point);
    }
    return (m[1] === '-' ? '-' : '') + whole + (rest === '' ? '' : `.${rest}`);
}

const DAY_MS = 86_400_000;
/** 9999-12-31 in each system. */
const LAST_SERIAL = { 1900: 2_958_465, 1904: 2_957_003 } as const;

/**
 * The day a date cell's number stands for, or null when it stands for none. A
 * time of day is left out. The 1900 system counts a 29 February 1900 that never
 * was, so its days up to then are one further on, and day 60 is no day.
 */
export function daySerialToIso(serial: string, date1904: boolean): string | null {
    const m = /^(\d{1,7})(?:\.\d+)?$/.exec(serial);
    if (!m) return null;
    const day = parseInt(m[1]!, 10);
    if (day > LAST_SERIAL[date1904 ? 1904 : 1900]) return null;
    if (date1904) return new Date(Date.UTC(1904, 0, 1) + day * DAY_MS).toISOString().slice(0, 10);
    if (day === 0 || day === 60) return null;
    return new Date(Date.UTC(1899, 11, day < 60 ? 31 : 30) + day * DAY_MS).toISOString().slice(0, 10);
}

/** `BC12` → 55; refuses what is not a cell of a sheet. */
function columnOf(ref: string): number {
    let column = 0;
    let i = 0;
    for (; i < ref.length; i++) {
        const c = ref.charCodeAt(i);
        if (c < 65 || c > 90) break;
        column = column * 26 + c - 64;
        if (column > MAX_SHEET_COLUMNS) throw damaged();
    }
    if (column === 0) throw damaged();
    return column;
}

// ─── Rows ───

interface SheetContext {
    strings: SharedStrings;
    styles: { day: boolean; zeros: number }[];
    date1904: boolean;
    /** The file says its stored formula results are to be worked out again when it is opened. */
    formulasStale: boolean;
    limits: TabularLimits;
}

/** Collects a worksheet's rows as its XML goes by. */
class SheetReader implements XmlHandler {
    /** Rows completed since they were last taken. */
    ready: TabularRow[] = [];

    private inData = false;
    private row: TabularRow | null = null;
    private line = 0;
    private rowChars = 0;

    /** The cell being read, 1-based; 0 between cells. */
    private column = 0;
    private lastColumn = 0;
    private type = 'n';
    private style = 0;
    private hasFormula = false;
    private hasValue = false;
    private inInline = false;
    private inPhonetic = false;
    private collecting = false;
    private readonly value: BoundedText;

    constructor(private readonly context: SheetContext) {
        this.value = new BoundedText(context.limits.maxCellChars);
    }

    open(name: string, tag: string, depth: number): void {
        if (!this.inData) {
            if (depth === 1 && name !== 'worksheet') throw damaged();
            if (depth === 2 && name === 'sheetData') this.inData = true;
            return;
        }
        if (depth === 3 && name === 'row') this.openRow(tag);
        else if (depth === 4 && name === 'c' && this.row) this.openCell(tag);
        else if (this.column === 0) return;
        else if (depth === 5) {
            if (name === 'f') this.hasFormula = true;
            else if (name === 'is') {
                // What a cell holds inline is text, whether or not `t` says so.
                this.inInline = true;
                this.type = 'inlineStr';
                this.value.clear();
            }
            // `t="inlineStr"` with its text in `<v>` is what some programs write by mistake.
            else if (name === 'v' && !this.inInline) this.hasValue = this.collecting = true;
        } else if (!this.inInline) return;
        else if (name === 'rPh') this.inPhonetic = true;
        else if (name === 't' && !this.inPhonetic) this.hasValue = this.collecting = true;
    }

    close(name: string, depth: number): void {
        if (!this.inData) return;
        if (depth === 2) this.inData = false;
        else if (depth === 3) this.closeRow();
        else if (depth === 4) this.closeCell();
        else {
            this.collecting = false;
            if (name === 'rPh') this.inPhonetic = false;
        }
    }

    text(piece: string): void {
        if (this.collecting) this.value.add(piece);
    }

    private openRow(tag: string): void {
        const r = attribute(tag, 'r');
        const line = r === undefined ? this.line + 1 : /^\d{1,7}$/.test(r) ? parseInt(r, 10) : 0;
        // Out of order, a row would be reported under another's number.
        if (line <= this.line || line > MAX_SHEET_ROWS) throw damaged();
        this.line = line;
        this.row = { line, cells: [], types: [] };
        if (isTrue(attribute(tag, 'hidden'))) this.row.hidden = true;
        this.rowChars = 0;
        this.column = 0;
        this.lastColumn = 0;
    }

    private closeRow(): void {
        const row = this.row;
        this.row = null;
        // A blank row is no row, whatever its formatting.
        if (row && (row.issues || row.cells.some((c) => c.trim() !== ''))) this.ready.push(row);
    }

    private openCell(tag: string): void {
        const ref = attribute(tag, 'r');
        this.column = ref === undefined ? this.lastColumn + 1 : columnOf(ref);
        if (this.column <= this.lastColumn || this.column > MAX_SHEET_COLUMNS) throw damaged();
        this.lastColumn = this.column;
        this.type = attribute(tag, 't') ?? 'n';
        this.style = Number(attribute(tag, 's') ?? '0');
        this.hasFormula = this.hasValue = this.collecting = this.inInline = this.inPhonetic = false;
        this.value.clear();
    }

    private closeCell(): void {
        const row = this.row;
        if (!row || this.column === 0) return;
        const raw = this.value.value;
        // `<f>` with nothing stored, or with a result the file itself does not
        // vouch for: a value the reader cannot know, not an empty cell or a zero.
        if (this.hasFormula && (this.context.formulasStale || !this.hasValue || (raw === '' && this.type === 'n'))) this.put(row, '', 'empty', 'FORMULA_NOT_CALCULATED');
        else if (this.hasValue && !(raw === '' && this.type === 'n')) this.putValue(row, raw);
        this.column = 0;
    }

    private putValue(row: TabularRow, raw: string): void {
        const cut = this.value.cut ? 'CELL_TOO_LONG' : undefined;
        switch (this.type) {
            case 's': {
                const found = /^\d{1,10}$/.test(raw) ? this.context.strings.get(parseInt(raw, 10)) : undefined;
                if (!found) throw damaged();
                return this.put(row, found.text, 'text', found.cut ? 'CELL_TOO_LONG' : undefined);
            }
            case 'str':
            case 'inlineStr':
                return this.put(row, unescapeText(raw), 'text', cut);
            case 'b':
                return this.put(row, isTrue(raw) ? 'TRUE' : 'FALSE', 'boolean');
            case 'e':
                return this.put(row, raw, 'error', 'CELL_ERROR');
            case 'd': {
                const day = /^(\d{4}-\d{2}-\d{2})(?:T.*)?$/.exec(raw)?.[1];
                const real = day !== undefined && !Number.isNaN(Date.parse(day)) && new Date(day).toISOString().startsWith(day);
                return real ? this.put(row, day, 'day') : this.put(row, raw, 'text', 'DATE_OUT_OF_RANGE');
            }
            case 'n': {
                const number = plainDecimal(raw.trim());
                if (number === null) return this.put(row, raw, 'text', 'CELL_NOT_A_NUMBER');
                const style = this.context.styles[this.style];
                if (!style?.day) {
                    if (style && style.zeros > 0) (row.zeroFilled ??= {})[this.column - 1] = style.zeros;
                    return this.put(row, number, 'number');
                }
                const day = daySerialToIso(number, this.context.date1904);
                return day === null ? this.put(row, number, 'number', 'DATE_OUT_OF_RANGE') : this.put(row, day, 'day');
            }
            default:
                throw damaged();
        }
    }

    private put(row: TabularRow, text: string, type: TabularCellType, issue?: TabularIssue['code']): void {
        const { maxColumns, maxRowChars } = this.context.limits;
        const column = this.column;
        const report = (code: TabularIssue['code'], at?: number) => (row.issues ??= []).push(at === undefined ? { code } : { code, column: at });
        if (column > maxColumns) {
            if (text.trim() !== '' && !row.issues?.some((i) => i.code === 'ROW_TOO_LONG')) report('ROW_TOO_LONG', column);
            return;
        }
        while (row.cells.length < column - 1) {
            row.cells.push('');
            row.types!.push('empty');
        }
        this.rowChars += text.length;
        if (this.rowChars > maxRowChars) {
            if (!row.issues?.some((i) => i.code === 'ROW_TOO_LARGE')) report('ROW_TOO_LARGE');
            text = '';
            type = 'empty';
        } else if (issue) report(issue, column);
        row.cells.push(text);
        row.types!.push(type);
    }
}

// ─── The workbook ───

interface SheetPart extends TabularSheet {
    entry: ZipEntry;
}

export class XlsxWorkbook {
    private context: Promise<SheetContext> | null = null;

    private constructor(
        private readonly zip: ZipFile,
        private readonly parts: SheetPart[],
        private readonly stylesPart: ZipEntry | undefined,
        private readonly stringsPart: ZipEntry | undefined,
        private readonly date1904: boolean,
        private readonly formulasStale: boolean,
        private readonly limits: TabularLimits,
    ) {}

    static async open(file: FileHandle, size: number, limits: TabularLimits): Promise<XlsxWorkbook> {
        const zip = await ZipFile.open(file, size, limits);
        const root = [...(await readRelationships(zip, '')).values()].find((r) => r.type === 'officeDocument')?.target;
        if (!root) {
            // An OpenDocument sheet says what it is; anything else is a zip of something.
            const mimetype = zip.find('mimetype');
            throw new TabularRefusal(mimetype && zip.find('content.xml') ? 'TABULAR_ODS_NOT_SUPPORTED' : 'TABULAR_NOT_A_TABLE');
        }
        if (/\.bin$/i.test(root)) throw new TabularRefusal('TABULAR_XLSB_NOT_SUPPORTED');
        const workbook = zip.find(root);
        if (!workbook) throw damaged();

        const relationships = await readRelationships(zip, root);
        const parts: SheetPart[] = [];
        let date1904 = false;
        let formulasStale = false;
        let sheets = 0;
        await parsePart(zip, workbook, {
            open(name, tag, depth) {
                // A Word file or a presentation is a package too.
                if (depth === 1 && name !== 'workbook') throw new TabularRefusal('TABULAR_NOT_A_TABLE');
                if (depth === 2 && name === 'workbookPr') date1904 = isTrue(attribute(tag, 'date1904'));
                // XlsxWriter stores 0 as the result of every formula and says so here.
                // Excel works them out and leaves this off when it saves the file.
                if (depth === 2 && name === 'calcPr') formulasStale = isTrue(attribute(tag, 'fullCalcOnLoad'));
                if (depth !== 3 || name !== 'sheet') return;
                if (++sheets > MAX_SMALL_ITEMS) throw damaged();
                const relationship = relationships.get(prefixedAttribute(tag, 'id') ?? '');
                // A chart or a macro sheet has no rows.
                if (relationship?.type !== 'worksheet') return;
                const entry = relationship.target === null ? undefined : zip.find(relationship.target);
                if (!entry) throw damaged();
                parts.push({ index: parts.length, name: attribute(tag, 'name') ?? '', hidden: (attribute(tag, 'state') ?? 'visible') !== 'visible', entry });
            },
            close: nothing,
            text: nothing,
        });
        const partOf = (type: string) => {
            const target = [...relationships.values()].find((r) => r.type === type)?.target;
            return target ? zip.find(target) : undefined;
        };
        return new XlsxWorkbook(zip, parts, partOf('styles'), partOf('sharedStrings'), date1904, formulasStale, limits);
    }

    get sheets(): TabularSheet[] {
        return this.parts.map(({ index, name, hidden }) => ({ index, name, hidden }));
    }

    /** `sheet` is a name or an index; absent, the first sheet that is not hidden. */
    rows(options: TabularRowsOptions & { sheet?: string | number }): TabularRows {
        const { sheet } = options;
        const part =
            sheet === undefined
                ? (this.parts.find((p) => !p.hidden) ?? this.parts[0])
                : this.parts.find((p) => (typeof sheet === 'number' ? p.index === sheet : p.name === sheet));
        if (!part) throw new TabularRefusal('TABULAR_SHEET_NOT_FOUND');
        const gate = new RowGate(options.headerLine, this.limits.maxRows.xlsx, true);
        const loaded = () => (this.context ??= this.load());
        const zip = this.zip;
        return rowsOf(gate.stats, async function* () {
            const reader = new SheetReader(await loaded());
            for await (const _ of parsePieces(zip, part.entry, reader)) {
                const ready = reader.ready;
                reader.ready = [];
                for (const row of ready) {
                    const passed = gate.pass(row);
                    if (passed) yield passed;
                }
            }
            gate.finish();
        });
    }

    /** What every sheet shares; read once, when the first rows are asked for. */
    private async load(): Promise<SheetContext> {
        const styles = await readCellStyles(this.zip, this.stylesPart);
        const strings = await readSharedStrings(this.zip, this.stringsPart, this.limits);
        return { strings, styles, date1904: this.date1904, formulasStale: this.formulasStale, limits: this.limits };
    }
}
