/**
 * Reading a bank's statement file (Inflect Business P20.1a). Pure: bytes and
 * a mapping in, dated and signed lines out, or one named refusal.
 *
 * A mapping profile says how ONE bank writes its file: the delimiter, the
 * line the header stands on, the date and number formats and which column is
 * what. Everything is read strictly. A line the mapping cannot read refuses
 * the whole file with its line number, because a statement with a line left
 * out no longer adds up; nothing is rounded, guessed or skipped but blank
 * lines.
 *
 * @module lib/erp/bank-file
 */
import { isCalendarDay } from './books';
import { CURRENCY_CODE, parseSignedMinor } from './ledger';

export const BANK_FILE_LIMITS = { maxBytes: 2 * 1024 * 1024, maxLines: 5000, maxCellChars: 1000 } as const;

export const BANK_FILE_DELIMITERS = [',', ';', '\t'] as const;
export const BANK_FILE_DATE_FORMATS = ['YYYY-MM-DD', 'DD.MM.YYYY', 'DD/MM/YYYY', 'MM/DD/YYYY', 'YYYYMMDD'] as const;
export const BANK_FILE_ENCODINGS = ['utf-8', 'windows-1251'] as const;
export const BANK_FILE_AMOUNT_STYLES = ['SIGNED', 'DEBIT_CREDIT', 'INDICATOR'] as const;

/** The columns a mapping may name, by header text. */
export const BANK_FILE_COLUMNS = [
    'bookingDay', 'valueDay', 'amount', 'debit', 'credit', 'indicator', 'currency', 'externalId', 'reference',
    'narrative', 'payer', 'payerAccount', 'balanceAfter',
] as const;
export type BankFileColumn = (typeof BANK_FILE_COLUMNS)[number];

export interface BankFileMapping {
    readonly delimiter: (typeof BANK_FILE_DELIMITERS)[number];
    readonly encoding: (typeof BANK_FILE_ENCODINGS)[number];
    /** The line of the file the header stands on, from 1; lines before it are the bank's preamble. */
    readonly headerLine: number;
    readonly dateFormat: (typeof BANK_FILE_DATE_FORMATS)[number];
    readonly decimalSeparator: '.' | ',';
    /** `SIGNED`: one column with a sign. `DEBIT_CREDIT`: a column each. `INDICATOR`: an amount and a column saying which. */
    readonly amountStyle: (typeof BANK_FILE_AMOUNT_STYLES)[number];
    /** With `INDICATOR`: the text that means money out. */
    readonly debitIndicator?: string;
    /** Header text per column. */
    readonly columns: Readonly<Partial<Record<BankFileColumn, string>>>;
}

export interface BankStatementEntry {
    /** 1, 2, … in the order the bank wrote them. */
    readonly lineNo: number;
    readonly bookingDay: string;
    readonly valueDay: string;
    readonly signedMinor: number;
    readonly externalId: string | null;
    readonly reference: string | null;
    readonly narrative: string | null;
    readonly payer: string | null;
    readonly payerAccount: string | null;
    readonly balanceAfterMinor: number | null;
    /** The line as received. */
    readonly original: string;
}

export type BankFileRefusal =
    | 'ERP_BANK_FILE_EMPTY'
    | 'ERP_BANK_FILE_TOO_LARGE'
    | 'ERP_BANK_FILE_NOT_TEXT'
    | 'ERP_BANK_FILE_QUOTE'
    | 'ERP_BANK_FILE_COLUMN_MISSING'
    | 'ERP_BANK_FILE_TOO_MANY_LINES'
    | 'ERP_BANK_FILE_LINE_INVALID';

export type BankFileResult =
    | { readonly ok: true; readonly entries: BankStatementEntry[] }
    | { readonly ok: false; readonly reason: BankFileRefusal; readonly line?: number; readonly column?: BankFileColumn };

export type BankMappingRefusal = { readonly field: string; readonly message: string };

/** Why a mapping cannot be used, or null. */
export function mappingRefusal(m: BankFileMapping): BankMappingRefusal | null {
    if (!(BANK_FILE_DELIMITERS as readonly string[]).includes(m.delimiter)) return { field: 'delimiter', message: 'A delimiter is a comma, a semicolon or a tab.' };
    if (!(BANK_FILE_ENCODINGS as readonly string[]).includes(m.encoding)) return { field: 'encoding', message: 'Unknown encoding.' };
    if (!Number.isInteger(m.headerLine) || m.headerLine < 1 || m.headerLine > 50) return { field: 'headerLine', message: 'The header stands on line 1 to 50.' };
    if (!(BANK_FILE_DATE_FORMATS as readonly string[]).includes(m.dateFormat)) return { field: 'dateFormat', message: 'Unknown date format.' };
    if (m.decimalSeparator !== '.' && m.decimalSeparator !== ',') return { field: 'decimalSeparator', message: 'The decimal separator is a point or a comma.' };
    if (!(BANK_FILE_AMOUNT_STYLES as readonly string[]).includes(m.amountStyle)) return { field: 'amountStyle', message: 'Unknown amount style.' };
    const named = Object.entries(m.columns).filter(([, header]) => typeof header === 'string' && header.trim().length > 0);
    for (const [column] of named) {
        if (!(BANK_FILE_COLUMNS as readonly string[]).includes(column)) return { field: 'columns', message: 'Unknown column.' };
    }
    const has = (c: BankFileColumn) => named.some(([column]) => column === c);
    if (!has('bookingDay')) return { field: 'columns.bookingDay', message: 'Name the column with the booking day.' };
    const wanted: Record<BankFileMapping['amountStyle'], BankFileColumn[]> = {
        SIGNED: ['amount'], DEBIT_CREDIT: ['debit', 'credit'], INDICATOR: ['amount', 'indicator'],
    };
    for (const c of wanted[m.amountStyle]) if (!has(c)) return { field: `columns.${c}`, message: 'Name the amount columns.' };
    if (m.amountStyle === 'INDICATOR' && !m.debitIndicator?.trim()) return { field: 'debitIndicator', message: 'Say which text means money out.' };
    const headers = named.map(([, header]) => foldHeader(header as string));
    if (new Set(headers).size !== headers.length) return { field: 'columns', message: 'Each column is named once.' };
    return null;
}

function foldHeader(text: string): string {
    return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

interface Row {
    readonly line: number;
    readonly cells: string[];
    readonly text: string;
}

/** Splits text into rows, each with the line it starts on; null when a quote never closes. */
function splitRows(text: string, delimiter: string): Row[] | null {
    const rows: Row[] = [];
    let cells: string[] = [];
    let cell = '';
    let quoted = false;
    let line = 1;
    let startLine = 1;
    let start = 0;
    const endRow = (end: number) => {
        cells.push(cell);
        rows.push({ line: startLine, cells, text: text.slice(start, end).replace(/\r$/, '') });
        cells = [];
        cell = '';
    };
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (quoted) {
            if (ch === '"' && text[i + 1] === '"') {
                cell += '"';
                i++;
            } else if (ch === '"') quoted = false;
            else {
                if (ch === '\n') line++;
                cell += ch;
            }
        } else if (ch === '"' && cell.trim() === '') {
            quoted = true;
            cell = '';
        } else if (ch === delimiter) {
            cells.push(cell);
            cell = '';
        } else if (ch === '\n') {
            endRow(i);
            line++;
            startLine = line;
            start = i + 1;
        } else if (ch !== '\r') cell += ch;
    }
    if (quoted) return null;
    if (start < text.length) endRow(text.length);
    return rows;
}

function readDay(text: string, format: BankFileMapping['dateFormat']): string | null {
    const t = text.trim();
    const patterns: Record<BankFileMapping['dateFormat'], [RegExp, (m: RegExpExecArray) => string]> = {
        'YYYY-MM-DD': [/^(\d{4})-(\d{2})-(\d{2})$/, (m) => `${m[1]}-${m[2]}-${m[3]}`],
        'DD.MM.YYYY': [/^(\d{2})\.(\d{2})\.(\d{4})$/, (m) => `${m[3]}-${m[2]}-${m[1]}`],
        'DD/MM/YYYY': [/^(\d{2})\/(\d{2})\/(\d{4})$/, (m) => `${m[3]}-${m[2]}-${m[1]}`],
        'MM/DD/YYYY': [/^(\d{2})\/(\d{2})\/(\d{4})$/, (m) => `${m[3]}-${m[1]}-${m[2]}`],
        YYYYMMDD: [/^(\d{4})(\d{2})(\d{2})$/, (m) => `${m[1]}-${m[2]}-${m[3]}`],
    };
    const [re, day] = patterns[format];
    const m = re.exec(t);
    const out = m ? day(m) : null;
    return out && isCalendarDay(out) ? out : null;
}

/** An amount as the bank writes it (grouping spaces, points, commas or apostrophes), signed, or null. */
export function readBankAmount(text: string, decimalSeparator: '.' | ','): number | null {
    let t = text.trim().replace(/[\u00a0\u202f ']/g, '').replace(/^\+/, '');
    const group = decimalSeparator === ',' ? '.' : ',';
    if (t.includes(group)) {
        // Grouping is accepted only where thousands stand, so a file read
        // under the wrong separator is refused, never read a hundredfold.
        const whole = t.split(decimalSeparator)[0].replace(/^-/, '');
        if (!new RegExp(`^\\d{1,3}(\\${group}\\d{3})+$`).test(whole)) return null;
        t = t.split(group).join('');
    }
    t = t.replace(decimalSeparator, '.');
    if (t === '-0' || t === '-0.00') t = '0';
    if (/^-?0\.0$/.test(t)) return 0;
    return parseSignedMinor(t);
}

function textOf(raw: string | undefined, max: number): string | null {
    const t = (raw ?? '').replace(/\s+/g, ' ').trim();
    return t.length === 0 ? null : t.slice(0, max);
}

/** Read a bank's file under a mapping (already accepted by `mappingRefusal`). */
export function readBankFile(bytes: Uint8Array, mapping: BankFileMapping, currency: string): BankFileResult {
    if (bytes.length === 0) return { ok: false, reason: 'ERP_BANK_FILE_EMPTY' };
    if (bytes.length > BANK_FILE_LIMITS.maxBytes) return { ok: false, reason: 'ERP_BANK_FILE_TOO_LARGE' };
    let text: string;
    try {
        text = new TextDecoder(mapping.encoding, { fatal: true }).decode(bytes);
    } catch {
        return { ok: false, reason: 'ERP_BANK_FILE_NOT_TEXT' };
    }
    if (text.includes('\u0000')) return { ok: false, reason: 'ERP_BANK_FILE_NOT_TEXT' };
    const rows = splitRows(text, mapping.delimiter);
    if (!rows) return { ok: false, reason: 'ERP_BANK_FILE_QUOTE' };
    const header = rows.find((r) => r.line === mapping.headerLine);
    if (!header) return { ok: false, reason: 'ERP_BANK_FILE_EMPTY' };
    const at = new Map<BankFileColumn, number>();
    const folded = header.cells.map(foldHeader);
    for (const column of BANK_FILE_COLUMNS) {
        const name = mapping.columns[column]?.trim();
        if (!name) continue;
        const index = folded.indexOf(foldHeader(name));
        if (index < 0) return { ok: false, reason: 'ERP_BANK_FILE_COLUMN_MISSING', column };
        at.set(column, index);
    }
    const body = rows.filter((r) => r.line > mapping.headerLine && r.cells.some((c) => c.trim() !== ''));
    if (body.length > BANK_FILE_LIMITS.maxLines) return { ok: false, reason: 'ERP_BANK_FILE_TOO_MANY_LINES' };

    const entries: BankStatementEntry[] = [];
    for (const row of body) {
        const bad = (column: BankFileColumn): BankFileResult => ({ ok: false, reason: 'ERP_BANK_FILE_LINE_INVALID', line: row.line, column });
        const cell = (c: BankFileColumn): string => {
            const i = at.get(c);
            return i === undefined ? '' : (row.cells[i] ?? '');
        };
        if (row.cells.some((c) => c.length > BANK_FILE_LIMITS.maxCellChars)) return bad('narrative');
        const bookingDay = readDay(cell('bookingDay'), mapping.dateFormat);
        if (!bookingDay) return bad('bookingDay');
        const valueDay = cell('valueDay').trim() === '' ? bookingDay : readDay(cell('valueDay'), mapping.dateFormat);
        if (!valueDay) return bad('valueDay');
        if (cell('currency').trim() !== '') {
            const c = cell('currency').trim().toUpperCase();
            if (!CURRENCY_CODE.test(c) || c !== currency) return bad('currency');
        }
        let signedMinor: number | null;
        let amountColumn: BankFileColumn = 'amount';
        if (mapping.amountStyle === 'DEBIT_CREDIT') {
            const debit = cell('debit').trim() === '' ? 0 : readBankAmount(cell('debit'), mapping.decimalSeparator);
            const credit = cell('credit').trim() === '' ? 0 : readBankAmount(cell('credit'), mapping.decimalSeparator);
            amountColumn = 'debit';
            if (debit === null || credit === null || credit < 0) signedMinor = null;
            // Some banks print money out with a sign in its own column.
            else signedMinor = credit !== 0 && debit !== 0 ? null : credit - Math.abs(debit);
        } else {
            const amount = readBankAmount(cell('amount'), mapping.decimalSeparator);
            if (mapping.amountStyle === 'SIGNED' || amount === null) signedMinor = amount;
            else if (amount < 0) signedMinor = null;
            else signedMinor = foldHeader(cell('indicator')) === foldHeader(mapping.debitIndicator ?? '') ? -amount : amount;
        }
        if (signedMinor === null || signedMinor === 0) return bad(amountColumn);
        let balanceAfterMinor: number | null = null;
        if (cell('balanceAfter').trim() !== '') {
            balanceAfterMinor = readBankAmount(cell('balanceAfter'), mapping.decimalSeparator);
            if (balanceAfterMinor === null) return bad('balanceAfter');
        }
        const externalId = textOf(cell('externalId'), BANK_FILE_LIMITS.maxCellChars);
        if (externalId && externalId.length > 120) return bad('externalId');
        entries.push({
            lineNo: entries.length + 1, bookingDay, valueDay, signedMinor, externalId,
            reference: textOf(cell('reference'), 200), narrative: textOf(cell('narrative'), 1000), payer: textOf(cell('payer'), 300),
            payerAccount: textOf(cell('payerAccount'), 60), balanceAfterMinor, original: row.text.slice(0, 4000),
        });
    }
    return { ok: true, entries };
}
