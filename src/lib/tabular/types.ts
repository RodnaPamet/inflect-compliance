/**
 * What every tabular reader here answers with: one row shape for CSV and
 * .xlsx, the issues a single row can carry, and the named refusals that stop
 * a whole file.
 *
 * Two levels, never mixed. A REFUSAL is about the file (it cannot be read as a
 * table, or is over a limit): the reader throws `TabularRefusal`, and whatever
 * was read before it is worth nothing. An ISSUE is about one row: the row is
 * still handed over, with its line and the reason, so a caller can list every
 * bad row instead of stopping at the first.
 *
 * Neither ever holds what a cell said: a refusal reaches logs, and the rows of
 * a client's file must not.
 *
 * Pure: no I/O and no Node built-in, so a browser module may import it.
 */

export const TABULAR_LIMITS = {
    /** Data rows, after the header. */
    maxRows: { csv: 3_000_000, xlsx: 200_000 },
    /** The file as stored. An .xlsx is copied to a temporary file up to this size. */
    maxBytes: { csv: 4 * 1024 ** 3, xlsx: 200 * 1024 ** 2 },
    maxColumns: 500,
    /** What a spreadsheet cell can hold. */
    maxCellChars: 32_767,
    /** All cells of one row together. */
    maxRowChars: 1_000_000,
    /** Entries in an .xlsx package. */
    maxEntries: 5_000,
    /** Everything an .xlsx unpacks to, as its directory declares it. */
    maxInflatedBytes: 2 * 1024 ** 3,
    /** Unpacked over packed, asked of entries that unpack past 16 MB. */
    maxInflateRatio: 250,
    /** A workbook's shared text, held in memory while its rows are read: outside the JavaScript heap, so no heap limit bounds several at once. */
    maxSharedStringBytes: 96 * 1024 ** 2,
} as const;

type Widened<T> = { [K in keyof T]: T[K] extends number ? number : Widened<T[K]> };
export type TabularLimits = Widened<typeof TABULAR_LIMITS>;

export type TabularRefusalCode =
    // The file
    | 'TABULAR_FILE_EMPTY'
    /** The sheet that was asked for holds nothing; another one may. */
    | 'TABULAR_SHEET_EMPTY'
    | 'TABULAR_FILE_TOO_LARGE'
    /** It ended before (or went on after) the size it was said to have. */
    | 'TABULAR_FILE_INCOMPLETE'
    // What it is
    | 'TABULAR_XLS_NOT_SUPPORTED'
    | 'TABULAR_XLSB_NOT_SUPPORTED'
    | 'TABULAR_ODS_NOT_SUPPORTED'
    /** HTML or XML given an .xls or .csv name, as many systems "export to Excel". */
    | 'TABULAR_MARKUP_NOT_SUPPORTED'
    | 'TABULAR_PASSWORD_PROTECTED'
    /** A picture, a PDF, a Word file, a zip of something else; UTF-16 text with no byte-order mark, unless the caller names it. */
    | 'TABULAR_NOT_A_TABLE'
    // Its rows
    | 'TABULAR_HEADER_NOT_FOUND'
    | 'TABULAR_NO_ROWS'
    | 'TABULAR_TOO_MANY_ROWS'
    // CSV
    /** Bytes that are not in the file's encoding: in UTF-8, `line` is the first such line; in UTF-16, a line at most 64 KB before it. */
    | 'TABULAR_ENCODING_MISMATCH'
    | 'TABULAR_UNTERMINATED_QUOTE'
    // .xlsx
    | 'TABULAR_ARCHIVE_DAMAGED'
    | 'TABULAR_ARCHIVE_UNSAFE_NAME'
    | 'TABULAR_ARCHIVE_TOO_MANY_ENTRIES'
    /** It unpacks to too much, or to more than it declared. */
    | 'TABULAR_ARCHIVE_BOMB'
    /** A document type or an entity declaration, which a spreadsheet never has. */
    | 'TABULAR_XML_NOT_ALLOWED'
    | 'TABULAR_WORKBOOK_DAMAGED'
    | 'TABULAR_SHARED_STRINGS_TOO_LARGE'
    | 'TABULAR_SHEET_NOT_FOUND';

export interface TabularRefusalDetail {
    /** The line of the file, where one is known (the quote that never closed, the damaged character). */
    line?: number;
    /** The limit that was passed. */
    limit?: number;
}

export class TabularRefusal extends Error {
    constructor(
        public readonly code: TabularRefusalCode,
        public readonly detail: TabularRefusalDetail = {},
    ) {
        super(code);
        this.name = 'TabularRefusal';
    }
}

export type TabularIssueCode =
    /** Fewer cells than the header, or than every row before it (CSV only: a workbook leaves empty cells out). */
    | 'ROW_TOO_SHORT'
    /** A filled cell beyond the header, or beyond `maxColumns`. In a CSV file an empty one too: a separator inside a name moves the rest of its row. */
    | 'ROW_TOO_LONG'
    /** Over `maxRowChars`; the cells past it are empty. */
    | 'ROW_TOO_LARGE'
    /** Over `maxCellChars`; the cell is cut there. */
    | 'CELL_TOO_LONG'
    /** Text after a closing quote (`"Rose" Ltd;5`): two rows may have run together. */
    | 'TEXT_AFTER_QUOTE'
    /** `#REF!`, `#N/A` and the like; the cell holds that text. */
    | 'CELL_ERROR'
    /**
     * A formula with no result, or in a workbook that says its results are to be
     * worked out when it is opened, as programs that calculate none write it; the
     * cell is empty. Opening the file in Excel and saving it is the cure.
     */
    | 'FORMULA_NOT_CALCULATED'
    /** A number cell whose value is not one; the cell holds it as written. */
    | 'CELL_NOT_A_NUMBER'
    /** A date cell whose number is no day of the calendar; the cell holds the number. */
    | 'DATE_OUT_OF_RANGE';

export interface TabularIssue {
    code: TabularIssueCode;
    /** 1-based, when the issue is one cell's. */
    column?: number;
}

/**
 * What a workbook says a cell is. A `number` is plain decimal text with a
 * point (`-1234.5`) and a `day` is `yyyy-mm-dd`, whatever the sheet shows; a
 * `text` is what somebody typed, in whatever convention they use.
 */
export type TabularCellType = 'empty' | 'text' | 'number' | 'day' | 'boolean' | 'error';

export interface TabularRow {
    /**
     * 1-based: the line of a CSV file the row starts on (a quoted cell may hold
     * line breaks), or a sheet's own row number.
     */
    line: number;
    /**
     * As written, not trimmed. A row of blank cells is no row. A cell may share
     * memory with the piece of file it came from: to keep a few cells of a
     * large file, copy them.
     */
    cells: string[];
    /** Beside `cells`, from a workbook only: a CSV cell is text. */
    types?: TabularCellType[];
    /** By column (0-based), how many digits a workbook shows of a whole number: `00000` makes 123 the code 00123. */
    zeroFilled?: Record<number, number>;
    /** A row the workbook hides. It is a row like any other. */
    hidden?: true;
    issues?: TabularIssue[];
}

export interface TabularStats {
    /** Data rows handed over so far; the header is not one. */
    rows: number;
    /** Of those, the ones the workbook hides. */
    hiddenRows: number;
    /** Of those, the ones carrying an issue. */
    rowsWithIssues: number;
}

/** Rows as they are read. Can be iterated once; `stats` is current throughout. */
export interface TabularRows extends AsyncIterable<TabularRow> {
    readonly stats: Readonly<TabularStats>;
}

export interface TabularRowsOptions {
    /**
     * The line the header is on; the rows before it are left out. Absent, the
     * first row that is not blank. The header is the first row handed over; it
     * sets the width every later row is held to, and only the rows after it
     * count towards `maxRows`.
     *
     * `null` reads every row as it is, with no header and no width: for a
     * preview from which a person picks the header.
     */
    headerLine?: number | null;
}

/** Rows and their figures as one object, refusing a second walk: its figures would be of both. */
export function rowsOf(stats: TabularStats, read: () => AsyncGenerator<TabularRow>): TabularRows {
    let walked = false;
    return {
        stats,
        [Symbol.asyncIterator]() {
            if (walked) throw new Error('These rows were read already: call rows() again');
            walked = true;
            return read();
        },
    };
}

/** Holds rows to a header and a limit, the same way whatever file they came from. */
export class RowGate {
    readonly stats: TabularStats = { rows: 0, hiddenRows: 0, rowsWithIssues: 0 };
    private width: number | null = null;
    /** CSV: how many cells the header line has, and how many every row does. */
    private headerCells = 0;
    private rowCells: number | null = null;

    constructor(
        private readonly headerLine: number | null | undefined,
        private readonly maxRows: number,
        /** A workbook leaves a row's trailing empty cells out, so there a short row is a full one. */
        private readonly padShortRows: boolean,
    ) {}

    /** The row to hand over, or null for one above the header. */
    pass(row: TabularRow): TabularRow | null {
        if (this.headerLine !== null && this.width === null) {
            if (this.headerLine !== undefined && row.line < this.headerLine) return null;
            if (this.headerLine !== undefined && row.line > this.headerLine) throw new TabularRefusal('TABULAR_HEADER_NOT_FOUND', { line: this.headerLine });
            this.headerCells = row.cells.length;
            this.width = filledWidth(row.cells);
            row.cells.length = this.width;
            if (row.types) row.types.length = this.width;
            return row;
        }
        if (this.stats.rows >= this.maxRows) throw new TabularRefusal('TABULAR_TOO_MANY_ROWS', { limit: this.maxRows });
        if (this.width !== null) this.fit(row, this.width);
        this.stats.rows++;
        if (row.hidden) this.stats.hiddenRows++;
        if (row.issues) this.stats.rowsWithIssues++;
        return row;
    }

    /** Every row was read: refuse a file with no header, or a header and nothing under it. */
    finish(): void {
        if (this.headerLine === null || this.width === null) {
            if (this.stats.rows > 0) return;
            throw this.headerLine == null ? new TabularRefusal(this.padShortRows ? 'TABULAR_SHEET_EMPTY' : 'TABULAR_FILE_EMPTY') : new TabularRefusal('TABULAR_HEADER_NOT_FOUND', { line: this.headerLine });
        }
        if (this.stats.rows === 0) throw new TabularRefusal('TABULAR_NO_ROWS');
    }

    private fit(row: TabularRow, width: number): void {
        const cells = row.cells.length;
        if (!this.padShortRows) {
            // Some programs end every row with a separator the header does not have.
            // One row that does has a separator inside a name, and its figures have moved.
            this.rowCells ??= cells >= width && filledWidth(row.cells) <= width ? cells : this.headerCells;
            const code = cells > this.rowCells ? 'ROW_TOO_LONG' : cells < this.rowCells && this.rowCells > this.headerCells ? 'ROW_TOO_SHORT' : null;
            if (code) {
                if (!row.issues?.some((i) => i.code === code)) (row.issues ??= []).push({ code, column: cells });
                return;
            }
        }
        if (row.cells.length > width) {
            const filled = filledWidth(row.cells);
            if (filled > width) {
                // `maxColumns` says it once already.
                if (!row.issues?.some((i) => i.code === 'ROW_TOO_LONG')) (row.issues ??= []).push({ code: 'ROW_TOO_LONG', column: filled });
                return;
            }
            // Empty cells beyond the header are padding.
            row.cells.length = width;
            if (row.types) row.types.length = width;
        } else if (row.cells.length < width) {
            if (!this.padShortRows) {
                (row.issues ??= []).push({ code: 'ROW_TOO_SHORT', column: row.cells.length });
                return;
            }
            while (row.cells.length < width) {
                row.cells.push('');
                row.types?.push('empty');
            }
        }
    }
}

function filledWidth(cells: readonly string[]): number {
    let n = cells.length;
    while (n > 0 && cells[n - 1]!.trim() === '') n--;
    return n;
}
