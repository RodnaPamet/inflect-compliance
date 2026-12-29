/**
 * THE FIRST LINES OF A CLIENT'S FILE (Infleqt Audit 6b), read in the web app so
 * the page opens at once. A CSV file of any size is looked at through its first
 * 4 MB. A workbook is copied to disk whole, so one at a time in a process.
 *
 * Whether a file is a table at all is found here, and the reader's own code says
 * why it is not. Nothing here is written down.
 */
import { DATASET_TABULAR_LIMITS, readClientFile, type StoredClientFile } from './audit-dataset-file';
import { ConflictError } from '@/lib/errors/types';
import { PREVIEW_CELL_MAX, PREVIEW_CSV_BYTES, PREVIEW_LINES, PREVIEW_SAMPLE_CELLS, PREVIEW_SAMPLE_LINES, PREVIEW_SHEETS_TRIED } from '@/lib/audit-datasets/limits';
import { headerText } from '@/lib/audit-datasets/reading';
import { headerKeyText } from '@/lib/audit-datasets/header-suggestions';
import { kindOf, openTabular, RowGate, TabularRefusal, type CsvDelimiter, type CsvEncoding, type CsvShape, type TabularFile, type TabularRow } from '@/lib/tabular';

export interface FileLook {
    encoding?: CsvEncoding;
    delimiter?: CsvDelimiter;
    sheet?: string;
    headerLine?: number;
}

export interface PreviewedFile {
    csv: Pick<CsvShape, 'encoding' | 'encodingCertain' | 'delimiter' | 'delimiterCertain'> | null;
    /** `sameHeaders`: another sheet with the column names of this one, as in a workbook with a sheet per month. */
    sheets: { name: string; hidden: boolean; sameHeaders?: true }[];
    sheet: string | null;
    headerLine: number;
    headers: string[];
    /** The first lines of the file, the header and what stands above it among them: to pick the header from. */
    top: TabularRow[];
    /** The lines after the header, as the job reads them, up to a thousand; long cells are cut. */
    rows: TabularRow[];
}

let workbookOpen = false;

/** The start of a file and what it is by it. A file too large to be read as that is refused. */
async function startOf(file: StoredClientFile, encoding: CsvEncoding | undefined) {
    if (file.sizeBytes === 0) throw new TabularRefusal('TABULAR_FILE_EMPTY');
    const start = await collect(readClientFile(file, { start: 0, end: Math.min(file.sizeBytes, PREVIEW_CSV_BYTES) - 1 }));
    const kind = kindOf(start.subarray(0, 4096), encoding);
    const { maxBytes } = DATASET_TABULAR_LIMITS;
    if ((kind === 'csv' || kind === 'xlsx') && file.sizeBytes > maxBytes[kind]) throw new TabularRefusal('TABULAR_FILE_TOO_LARGE', { limit: maxBytes[kind] });
    return { start, kind };
}

async function openCsvStart(file: StoredClientFile, start: Buffer, look: FileLook): Promise<{ opened: TabularFile; cut: boolean }> {
    const cut = file.sizeBytes > start.length;
    const piece = cut ? wholeLines(start, look.encoding) : start;
    const opened = await openTabular(async function* () { yield piece; }, { encoding: look.encoding, delimiter: look.delimiter, limits: DATASET_TABULAR_LIMITS });
    return { opened, cut };
}

/** Anything that is not a CSV file. What is no workbook is refused by its own name. */
async function openWorkbook(file: StoredClientFile): Promise<{ opened: TabularFile; cut: boolean }> {
    return { opened: await openTabular(() => readClientFile(file), { bytes: file.sizeBytes, limits: DATASET_TABULAR_LIMITS }), cut: false };
}

/** How a CSV file is read: what the auditor chose, and what its first bytes say beside it. Null for a workbook. */
export async function csvShapeOf(file: StoredClientFile, look: Pick<FileLook, 'encoding' | 'delimiter'>): Promise<CsvShape | null> {
    const { start, kind } = await startOf(file, look.encoding);
    if (kind === 'xlsx') return null;
    const { opened } = await (kind === 'csv' ? openCsvStart(file, start, look) : oneWorkbookAtATime(() => openWorkbook(file)));
    await opened.close();
    return opened.csv;
}

export async function previewFile(file: StoredClientFile, look: FileLook): Promise<PreviewedFile> {
    const { start, kind } = await startOf(file, look.encoding);
    if (kind === 'csv') return readStart(await openCsvStart(file, start, look), look);
    return oneWorkbookAtATime(async () => readStart(await openWorkbook(file), look));
}

async function readStart({ opened, cut }: { opened: TabularFile; cut: boolean }, look: FileLook): Promise<PreviewedFile> {
    const { csv } = opened;
    try {
        const sheets: PreviewedFile['sheets'] = opened.sheets.flatMap(({ name, hidden }) => (name === null ? [] : [{ name, hidden }]));
        const visible = sheets.filter(({ hidden }) => !hidden);
        const seen = csv
            ? await lookAt(opened, null, look.headerLine ?? null, cut)
            : look.sheet !== undefined
              ? await lookAt(opened, look.sheet, look.headerLine ?? null, cut)
              : await firstTable(opened, visible.length > 0 ? visible : sheets, look.headerLine ?? null);
        if (!csv) await markSameHeaders(opened, visible.filter(({ name }) => name !== seen.sheet), seen.headers);
        return {
            csv: csv && { encoding: csv.encoding, encodingCertain: csv.encodingCertain, delimiter: csv.delimiter, delimiterCertain: csv.delimiterCertain },
            sheets,
            ...seen,
        };
    } finally {
        await opened.close();
    }
}

type SheetLook = Omit<PreviewedFile, 'csv' | 'sheets'>;

async function lookAt(opened: TabularFile, sheet: string | null, headerNamed: number | null, cut: boolean, lines = PREVIEW_SAMPLE_LINES): Promise<SheetLook> {
    const { headerLine, top, below } = await firstLines(opened, sheet, headerNamed, cut, lines);
    // The header sets the width the rest is held to, as it does for the job.
    const gate = new RowGate(headerLine, Infinity, opened.csv === null);
    const [header, ...rows] = below.flatMap((row) => gate.pass(row) ?? []);
    gate.finish();
    return { sheet, headerLine, headers: header!.cells.map(headerText), top, rows };
}

const isNoTable = (err: unknown): err is TabularRefusal => err instanceof TabularRefusal && ['TABULAR_SHEET_EMPTY', 'TABULAR_NO_ROWS', 'TABULAR_HEADER_NOT_FOUND'].includes(err.code);

/** The first sheet that is a table: a cover page stands before it in many workbooks. */
async function firstTable(opened: TabularFile, sheets: PreviewedFile['sheets'], headerNamed: number | null): Promise<SheetLook> {
    let narrow: SheetLook | null = null;
    let refused: TabularRefusal | null = null;
    for (const { name } of sheets.slice(0, PREVIEW_SHEETS_TRIED)) {
        try {
            const seen = await lookAt(opened, name, headerNamed, false);
            // A title over a few lines of text is one column, and no kind of data has only one.
            if (seen.headers.length > 1) return seen;
            narrow ??= seen;
        } catch (err) {
            if (!isNoTable(err)) throw err;
            refused ??= err;
        }
    }
    if (narrow) return narrow;
    throw refused ?? new TabularRefusal('TABULAR_SHEET_NOT_FOUND');
}

async function markSameHeaders(opened: TabularFile, others: PreviewedFile['sheets'], headers: readonly string[]): Promise<void> {
    for (const sheet of others.slice(0, PREVIEW_SHEETS_TRIED)) {
        try {
            if (headerKeyText((await lookAt(opened, sheet.name, null, false, 1)).headers) === headerKeyText(headers)) sheet.sameHeaders = true;
        } catch (err) {
            // Whatever is wrong with a sheet nobody chose, the chosen one can be read.
            if (!(err instanceof TabularRefusal)) throw err;
        }
    }
}

async function firstLines(opened: TabularFile, sheet: string | null, named: number | null, cut: boolean, lines: number) {
    const top: TabularRow[] = [];
    const seen: TabularRow[] = [];
    let headerLine = named;
    let cells = 0;
    const shape = opened.csv;
    try {
        for await (const row of opened.rows({ headerLine: null, sheet: sheet ?? undefined })) {
            if (shape?.separatorLine && row.line === 1) continue;
            const kept: TabularRow = { ...row, cells: row.cells.map((cell) => cell.slice(0, PREVIEW_CELL_MAX)) };
            if (top.length < PREVIEW_LINES) top.push(kept);
            if (headerLine === null && top.length === PREVIEW_LINES) headerLine = likelyHeader(top);
            if (named !== null && row.line < named) continue;
            // Its own arrays: the header's width is given to these.
            seen.push({ ...kept, cells: [...kept.cells], ...(row.types ? { types: [...row.types] } : {}), ...(row.issues ? { issues: [...row.issues] } : {}) });
            cells += row.cells.length;
            if (seen.length > lines + PREVIEW_LINES || cells > PREVIEW_SAMPLE_CELLS) break;
        }
    } catch (err) {
        // The first 4 MB ended inside a cell.
        if (!(cut && seen.length > 0 && err instanceof TabularRefusal && err.code === 'TABULAR_UNTERMINATED_QUOTE')) throw err;
    }
    headerLine ??= likelyHeader(top);
    const below = seen.filter(({ line }) => line >= headerLine).slice(0, lines + 1);
    return { headerLine, top, below };
}

const filled = (row: TabularRow) => row.cells.filter((cell) => cell.trim() !== '').length;

/** The first line nearly as full as the fullest: a title above a table fills one cell or two. */
function likelyHeader(top: readonly TabularRow[]): number {
    const most = Math.max(...top.map(filled), 0);
    return top.find((row) => filled(row) * 3 >= most * 2)?.line ?? 1;
}

async function collect(chunks: AsyncIterable<Uint8Array>): Promise<Buffer> {
    const pieces: Uint8Array[] = [];
    for await (const chunk of chunks) pieces.push(chunk);
    return Buffer.concat(pieces);
}

/** Up to the last line end, so a character or a line the cut went through is not taken for damage. */
function wholeLines(start: Buffer, encoding: CsvEncoding | undefined): Buffer {
    const little = (start[0] === 0xff && start[1] === 0xfe) || encoding === 'utf-16le';
    const wide = little || (start[0] === 0xfe && start[1] === 0xff) || encoding === 'utf-16be';
    if (!wide) {
        const at = Math.max(start.lastIndexOf(0x0a), start.lastIndexOf(0x0d));
        if (at !== -1) return start.subarray(0, at + 1);
    } else {
        for (let at = start.length - (start.length % 2) - 2; at >= 0; at -= 2) {
            const [low, high] = little ? [start[at], start[at + 1]] : [start[at + 1], start[at]];
            if (high === 0 && (low === 0x0a || low === 0x0d)) return start.subarray(0, at + 2);
        }
    }
    // Not a table, and not a wrong encoding, which the end of the piece would look like.
    throw new TabularRefusal('TABULAR_NOT_A_TABLE');
}

async function oneWorkbookAtATime<T>(work: () => Promise<T>): Promise<T> {
    if (workbookOpen) throw new ConflictError('Another file is being opened. Try again in a few seconds.', { reason: 'PREVIEW_BUSY' });
    workbookOpen = true;
    try {
        return await work();
    } finally {
        workbookOpen = false;
    }
}
