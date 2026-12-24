/**
 * The files' CSV, written and read back (Inflect Business P26.3): UTF-8, one
 * line a row, LF ends, a header row, quotes only where a cell needs them.
 *
 * Both ways work a line at a time, so a file of any length needs the memory
 * of one line.
 *
 * @module lib/erp/costing/export/csv
 */
import { createHash } from 'node:crypto';
import { neutralizeCsvCell } from '@/lib/csv/format-csv';
import { PURCHASE_COST_BASES, STOCK_EXPORT_COLUMNS, STOCK_MOVEMENT_KINDS, type StockCellType, type StockExportKind } from './contract';

export type ByteChunks = AsyncIterable<Uint8Array | string> | Iterable<Uint8Array | string>;

/** The longest line a reader accepts, in characters. */
const LINE_MAX = 64_000;

const CELL: Readonly<Record<Exclude<StockCellType, 'text'>, RegExp>> = {
    quantity: /^-?(0|[1-9]\d{0,13})(\.\d{0,5}[1-9])?$/,
    money: /^-?(0|[1-9]\d{0,15})\.\d{2}$/,
    price: /^-?(0|[1-9]\d{0,15})\.\d{2,6}$/,
    day: /^\d{4}-\d{2}-\d{2}$/,
    moment: /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2})?$/,
    count: /^[1-9]\d{0,9}$/,
    flag: /^(yes|no)$/,
    kind: new RegExp(`^(${Object.values(STOCK_MOVEMENT_KINDS).join('|')})$`),
    basis: new RegExp(`^(${PURCHASE_COST_BASES.join('|')})$`),
};
/** A control character in a name would break the line it is on. */
const CONTROL = /[\u0000-\u001f\u007f\u0085\u2028\u2029]+/g;
const NEEDS_QUOTES = /[",]/;

export function cellFits(type: StockCellType, optional: boolean, value: string): boolean {
    if (value === '') return optional;
    return type === 'text' || CELL[type].test(value);
}

/** What a typed cell reads as in the file: one line, and never a formula. */
export const textCell = (value: string): string => neutralizeCsvCell(value.replace(CONTROL, ' '));

const quoted = (cell: string): string => (NEEDS_QUOTES.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell);

export const exportHeaderLine = (kind: StockExportKind): string => `${STOCK_EXPORT_COLUMNS[kind].map((c) => c.name).join(',')}\n`;

/** One row: the line written, and its cells as a reader of the file gets them. */
export function exportRow(kind: StockExportKind, values: readonly string[]): { line: string; cells: string[] } {
    const columns = STOCK_EXPORT_COLUMNS[kind];
    if (values.length !== columns.length) throw new RangeError(`A ${kind} row has ${columns.length} cells.`);
    const cells = values.map((value, i) => {
        const { name, type, optional } = columns[i];
        const cell = type === 'text' ? textCell(value) : value;
        if (!cellFits(type, optional === true, cell)) throw new RangeError(`The ${name} of a ${kind} row is not a ${type}.`);
        return cell;
    });
    return { line: `${cells.map(quoted).join(',')}\n`, cells };
}

/** The cells of one line, or null when it is not a line this format writes. */
export function parseExportLine(line: string): string[] | null {
    if (!line.includes('"')) return line.includes('\r') ? null : line.split(',');
    const cells: string[] = [];
    let at = 0;
    for (;;) {
        if (line[at] !== '"') {
            const end = line.indexOf(',', at);
            const cell = end < 0 ? line.slice(at) : line.slice(at, end);
            if (cell.includes('"')) return null;
            cells.push(cell);
            if (end < 0) return cells;
            at = end + 1;
            continue;
        }
        let cell = '';
        at += 1;
        for (;;) {
            const end = line.indexOf('"', at);
            if (end < 0) return null;
            cell += line.slice(at, end);
            at = end + 1;
            if (line[at] !== '"') break;
            cell += '"';
            at += 1;
        }
        cells.push(cell);
        if (at === line.length) return cells;
        if (line[at] !== ',') return null;
        at += 1;
    }
}

export type ExportReadFailure = 'NOT_UTF8' | 'HEADER' | 'LINE' | 'CELL';
export class ExportReadError extends Error {
    constructor(readonly failure: ExportReadFailure, readonly lineNo: number) {
        super(`Line ${lineNo} of the file is not of this format: ${failure}.`);
        this.name = 'ExportReadError';
    }
}

/**
 * Read a file back a row at a time. The hash and length are of every byte
 * read, so they are only known once `rows` has run to its end.
 */
export function readExportFile(kind: StockExportKind, chunks: ByteChunks): { rows: AsyncGenerator<string[]>; digest: () => { sha256: string; byteLength: number } } {
    const hash = createHash('sha256');
    const columns = STOCK_EXPORT_COLUMNS[kind];
    const header = exportHeaderLine(kind).slice(0, -1);
    let byteLength = 0;
    let digest: string | null = null;

    async function* rows(): AsyncGenerator<string[]> {
        const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
        let rest = '';
        let lineNo = 0;
        const decode = (bytes?: Uint8Array): string => {
            try {
                return bytes ? decoder.decode(bytes, { stream: true }) : decoder.decode();
            } catch {
                throw new ExportReadError('NOT_UTF8', lineNo + 1);
            }
        };
        for await (const chunk of chunks) {
            const bytes = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
            hash.update(bytes);
            byteLength += bytes.byteLength;
            rest += decode(bytes);
            let from = 0;
            for (let end = rest.indexOf('\n', from); end >= 0; end = rest.indexOf('\n', from)) {
                const line = rest.slice(from, end);
                from = end + 1;
                lineNo += 1;
                if (lineNo === 1) {
                    if (line !== header) throw new ExportReadError('HEADER', 1);
                    continue;
                }
                const cells = parseExportLine(line);
                if (!cells || cells.length !== columns.length) throw new ExportReadError('LINE', lineNo);
                for (let i = 0; i < cells.length; i += 1) {
                    if (!cellFits(columns[i].type, columns[i].optional === true, cells[i])) throw new ExportReadError('CELL', lineNo);
                }
                yield cells;
            }
            rest = rest.slice(from);
            if (rest.length > LINE_MAX) throw new ExportReadError('LINE', lineNo + 1);
        }
        rest += decode();
        if (rest !== '') throw new ExportReadError('LINE', lineNo + 1);
        if (lineNo === 0) throw new ExportReadError('HEADER', 1);
        digest = hash.digest('hex');
    }
    return {
        rows: rows(),
        digest: () => {
            if (digest === null) throw new Error('The file has not been read to its end.');
            return { sha256: digest, byteLength };
        },
    };
}
