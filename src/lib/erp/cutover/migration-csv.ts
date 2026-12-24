/**
 * A former system's records as a CSV file (Inflect Business P27.1): one file per
 * kind, read in the browser into the rows the contract asks for. Pure.
 *
 * Nothing is guessed that could change a figure: the person says whether a comma
 * or a point starts the cents. The separator is read off the headings, whose
 * words hold none. A file with one wrong line gives no rows at all, and every
 * wrong cell is named by its line in the file and its heading.
 */
import { csvCell, UTF8_BOM } from '@/lib/csv/format-csv';
import { CSV_DELIMITERS, foldHeader, splitRows, type CsvRow } from '../csv-rows';
import { MIGRATION_ROWS_MAX, MIGRATION_STAGE_MAX, isSourceId, readMigrationContent, type MigrationKind, type RowProblem } from './migration';

export type MigrationCsvRead = 'text' | 'amount' | 'quantity' | 'percent' | 'int' | 'day' | 'month' | 'flag' | 'choice';

export interface MigrationCsvColumn {
    /** Where the value goes in the row: a field, or a list and its field. */
    readonly key: string;
    readonly en: string;
    readonly bg: string;
    readonly read: MigrationCsvRead;
    readonly needed: boolean;
    /** A choice's codes, each with the words that stand for it in a file. */
    readonly choices?: Readonly<Record<string, readonly string[]>>;
}

export const MIGRATION_CSV_MAX_BYTES = 10 * 1024 * 1024;
/** How many wrong cells are kept to show. All of them are counted. */
export const MIGRATION_CSV_PROBLEMS_SHOWN = 200;

const col = (key: string, en: string, bg: string, read: MigrationCsvRead = 'text', needed = true, choices?: MigrationCsvColumn['choices']): MigrationCsvColumn =>
    ({ key, en, bg, read, needed, ...(choices ? { choices } : {}) });
const opt = (key: string, en: string, bg: string, read: MigrationCsvRead = 'text', choices?: MigrationCsvColumn['choices']) => col(key, en, bg, read, false, choices);

const ID = col('sourceId', 'Record number', 'Номер на записа');
const SIDE = col('side', 'Side', 'Страна', 'choice', true, { DEBIT: ['Debit', 'Дебит'], CREDIT: ['Credit', 'Кредит'] });
const ACCOUNT = col('accountCode', 'Account', 'Сметка');
const AMOUNT = col('amount', 'Amount', 'Сума', 'amount');
const PARTY = [
    ID, col('legalName', 'Name', 'Име'), opt('partyKind', 'Company or person', 'Фирма или лице', 'choice', { COMPANY: ['Company', 'Фирма'], PERSON: ['Person', 'Лице'] }),
    col('countryCode', 'Country', 'Държава'), opt('currency', 'Currency', 'Валута'),
    opt('VAT.registrationNumber', 'VAT number', 'Номер по ДДС'), opt('VAT.countryCode', 'VAT country', 'Държава по ДДС'), opt('VAT.validFrom', 'VAT number since', 'По ДДС от', 'day'),
    opt('COMPANY.registrationNumber', 'Company number', 'ЕИК'), opt('COMPANY.countryCode', 'Company number country', 'Държава на ЕИК'), opt('COMPANY.validFrom', 'Company number since', 'ЕИК от', 'day'),
];
const OPEN_ITEM = [
    ID, col('partySourceId', 'Customer or supplier number', 'Номер на контрагента'), ACCOUNT, SIDE, AMOUNT, col('documentRef', 'Document number', 'Номер на документа'),
    col('documentDay', 'Document date', 'Дата на документа', 'day'), opt('dueDay', 'Due date', 'Падеж', 'day'),
];

/** The columns of each kind's file, in the order the template has them. */
export const MIGRATION_CSV_COLUMNS: Readonly<Record<MigrationKind, readonly MigrationCsvColumn[]>> = {
    CUSTOMERS: PARTY,
    SUPPLIERS: [
        ...PARTY, opt('paymentTermsDays', 'Days to pay', 'Дни за плащане', 'int'), opt('vendorId', 'Vendor record', 'Запис на доставчик'),
        opt('notTheVendor', 'Not a known vendor', 'Не е познат доставчик', 'flag'),
    ],
    ITEMS: [
        ID, col('sku', 'Item code', 'Код на артикула'), col('itemLabel', 'Item name', 'Име на артикула'),
        opt('itemKind', 'Goods or service', 'Стока или услуга', 'choice', { GOODS: ['Goods', 'Стока'], SERVICE: ['Service', 'Услуга'] }),
        col('unitCode', 'Unit code', 'Код на мярката'), col('unitLabel', 'Unit name', 'Име на мярката'), col('quantityDecimals', 'Decimal places', 'Знаци след запетаята', 'int'),
        col('listPrice', 'Price', 'Цена', 'amount'), col('vatRateBp', 'VAT rate, %', 'ДДС, %', 'percent'),
    ],
    OPENING_BALANCES: [
        ID, ACCOUNT, SIDE, AMOUNT, opt('costCenter', 'Cost centre', 'Разходен център'), opt('project', 'Project', 'Проект'), opt('department', 'Department', 'Отдел'),
    ],
    OPEN_RECEIVABLES: OPEN_ITEM,
    OPEN_PAYABLES: OPEN_ITEM,
    JOURNAL_LINES: [
        ID, col('lineKind', 'Balance or entry', 'Салдо или операция', 'choice', true, { BALANCE: ['Balance', 'Салдо'], ENTRY: ['Entry', 'Операция'] }),
        col('entryRef', 'Entry number', 'Номер на операцията'), col('entryDay', 'Entry date', 'Дата на операцията', 'day'), ACCOUNT, SIDE, AMOUNT,
        opt('documentRef', 'Document number', 'Номер на документа'),
    ],
    ASSETS: [
        ID, col('label', 'Asset name', 'Име на актива'), col('classCode', 'Asset class', 'Клас на актива'), col('reference', 'Purchase document', 'Документ за придобиване'),
        col('acquiredOn', 'Bought on', 'Придобит на', 'day'), col('inServiceOn', 'In use since', 'В употреба от', 'day'),
        col('components.label', 'Part', 'Част'), col('components.cost', 'Cost', 'Отчетна стойност', 'amount'), col('components.lifeMonths', 'Life in months', 'Срок в месеци', 'int'),
        opt('components.residual', 'Residual value', 'Остатъчна стойност', 'amount'), opt('components.taxRateBp', 'Tax rate, %', 'Данъчна норма, %', 'percent'),
        opt('components.priorBook', 'Depreciated so far', 'Натрупана амортизация', 'amount'), opt('components.priorTax', 'Depreciated so far for tax', 'Натрупана данъчна амортизация', 'amount'),
    ],
    BANK_CUTOFFS: [
        ID, col('identifierKind', 'Kind of number', 'Вид на номера', 'choice', true, { IBAN: ['IBAN'], LOCAL: ['Local', 'Местен'] }), col('identifier', 'Bank account number', 'Номер на банкова сметка'),
        ACCOUNT, col('currency', 'Currency', 'Валута'), col('statementBalance', 'Statement balance', 'Салдо по извлечение', 'amount'), col('statementDay', 'Statement date', 'Дата на извлечението', 'day'),
        opt('booksBalance', 'Balance in the books', 'Счетоводно салдо', 'amount'),
    ],
    LEAVE_BALANCES: [
        ID, col('employmentNumber', 'Employment number', 'Номер на трудово правоотношение'), col('openingDays', 'Days of leave left', 'Останали дни отпуск', 'int'), col('asOf', 'As of', 'Към дата', 'day'),
    ],
    PAYROLL_YTD: [
        ID, col('employmentNumber', 'Employment number', 'Номер на трудово правоотношение'), col('periodCode', 'Month', 'Месец', 'month'), col('gross', 'Gross pay', 'Брутно възнаграждение', 'amount'),
        col('insurableIncome', 'Insurable income', 'Осигурителен доход', 'amount'), col('employeeInsurance', 'Insurance, employee', 'Осигуровки от лицето', 'amount'),
        col('taxableIncome', 'Taxable income', 'Облагаем доход', 'amount'), col('incomeTax', 'Income tax', 'Данък върху дохода', 'amount'), col('netPay', 'Net pay', 'Нетно възнаграждение', 'amount'),
        col('employerInsurance', 'Insurance, employer', 'Осигуровки от работодателя', 'amount'),
    ],
    STOCK_LAYERS: [
        ID, col('warehouseCode', 'Warehouse code', 'Код на склада'), col('binCode', 'Location code', 'Код на мястото'), col('itemSourceId', 'Item number', 'Номер на артикула'),
        col('quantity', 'Quantity', 'Количество', 'quantity'), opt('lotCode', 'Lot', 'Партида'), opt('expiryDay', 'Expiry date', 'Срок на годност', 'day'), opt('serialCode', 'Serial number', 'Сериен номер'),
        col('layerValue', 'Value', 'Стойност', 'amount'), ACCOUNT,
    ],
};

/** Kinds whose file holds figures with a decimal sign, so the person says which one. */
export const asksDecimalSign = (kind: MigrationKind): boolean =>
    MIGRATION_CSV_COLUMNS[kind].some((c) => c.read === 'amount' || c.read === 'quantity' || c.read === 'percent');

/** An empty file with the headings of one kind, as a spreadsheet opens it: a semicolon where the comma is the decimal sign. */
export function migrationTemplateCsv(kind: MigrationKind, language: 'en' | 'bg'): string {
    return `${UTF8_BOM}${MIGRATION_CSV_COLUMNS[kind].map((c) => csvCell(c[language])).join(language === 'bg' ? ';' : ',')}\r\n`;
}

// ─── Read a file ─────────────────────────────────────────────────────────

export interface MigrationCsvProblem {
    /** The line in the file, the headings being line 1. */
    readonly line: number;
    /** The column's key, or null when it is about the whole line. */
    readonly column: string | null;
    readonly problem: 'MISSING' | 'UNREADABLE' | 'TOO_LONG' | 'TWICE' | 'DIFFERS' | 'EXTRA_CELLS';
}
export interface MigrationCsvRow { readonly sourceId: string; readonly content: Record<string, unknown> }
export type MigrationCsvRefusal =
    | { readonly reason: 'EMPTY' | 'TOO_LARGE' | 'NOT_UTF8' | 'QUOTE_OPEN' | 'TOO_MANY' }
    | { readonly reason: 'HEADINGS_MISSING'; readonly columns: readonly string[] }
    | { readonly reason: 'HEADINGS_UNKNOWN' | 'HEADINGS_TWICE'; readonly headings: readonly string[] }
    | { readonly reason: 'LINES'; readonly count: number; readonly problems: readonly MigrationCsvProblem[] };
export type MigrationCsvResult = { readonly ok: true; readonly rows: readonly MigrationCsvRow[] } | ({ readonly ok: false } & MigrationCsvRefusal);

/** A figure with the stated decimal sign as the contract writes it. Thousands are grouped only where thousands stand. */
export function decimalText(text: string, decimalSign: ',' | '.'): string | null {
    let t = text.trim().replace(/[\u00a0\u202f ']/g, '').replace(/^\+/, '').replace(/^\u2212/, '-');
    const group = decimalSign === ',' ? '.' : ',';
    if (t.includes(group)) {
        const whole = t.split(decimalSign)[0].replace(/^-/, '');
        if (!new RegExp(`^\\d{1,3}(\\${group}\\d{3})+$`).test(whole) || t.split(decimalSign).slice(1).join('').includes(group)) return null;
        t = t.split(group).join('');
    }
    t = t.replace(decimalSign, '.');
    if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
    // Leading zeros are a spreadsheet's, never a figure's.
    t = t.replace(/^(-?)0+(?=\d)/, '$1');
    return /^-0(\.0+)?$/.test(t) ? t.slice(1) : t;
}

/** Zeros after the last place a figure may have say nothing: 12.500 is 12.50. */
const atMost = (t: string | null, places: number): string | null => (t === null ? null : t.replace(new RegExp(`(\\.\\d{${places}})0+$`), '$1'));

/** Both ways of writing a day are plain, so either is taken. Whether the calendar has it is the contract's to say. */
function dayText(text: string): string | null {
    const dotted = /^(\d{2})\.(\d{2})\.(\d{4})(?: ?г\.?)?$/.exec(text);
    if (dotted) return `${dotted[3]}-${dotted[2]}-${dotted[1]}`;
    return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
}

const FLAG: Readonly<Record<string, boolean>> = { yes: true, да: true, true: true, '1': true, no: false, не: false, false: false, '0': false };

/** One cell as its row holds it, or null when it cannot be read as what its column is. */
function cellValue(column: MigrationCsvColumn, text: string, decimalSign: ',' | '.'): string | number | boolean | null {
    switch (column.read) {
        case 'amount': return atMost(decimalText(text, decimalSign), 2);
        case 'quantity': return atMost(decimalText(text, decimalSign), 6);
        case 'percent': {
            const p = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(atMost(decimalText(text.replace(/%$/, ''), decimalSign), 2) ?? '');
            return p ? Number(p[1]) * 100 + Number((p[2] ?? '').padEnd(2, '0')) : null;
        }
        case 'int': return /^\d{1,9}$/.test(text) ? Number(text) : null;
        case 'day': return dayText(text);
        case 'month': {
            const dotted = /^(\d{2})\.(\d{4})$/.exec(text);
            return /^\d{4}-\d{2}$/.test(text) ? text : dotted ? `${dotted[2]}-${dotted[1]}` : null;
        }
        case 'flag': return FLAG[text.toLowerCase()] ?? null;
        case 'choice': {
            const said = foldHeader(text);
            return Object.entries(column.choices ?? {}).find(([code, words]) => [code, ...words].some((w) => foldHeader(w) === said))?.[0] ?? null;
        }
        default: return text;
    }
}

const REGISTRATIONS = ['VAT', 'COMPANY'] as const;

interface Draft { sourceId: string; line: number; content: Record<string, unknown>; partLines: number[]; registrations: string[] }

/** The file's line and column a field of a row came from. */
function placeOf(draft: Draft, problem: RowProblem): { line: number; column: string | null } {
    const [list, at, field] = problem.field.split('.');
    if (list === 'components') return { line: draft.partLines[Number(at)] ?? draft.line, column: field ? `components.${field}` : null };
    if (list === 'registrations') return { line: draft.line, column: field ? `${draft.registrations[Number(at)]}.${field}` : null };
    return { line: draft.line, column: list === 'content' ? null : list };
}

/** The rows of a file under its own separator, and the column each heading names. */
function headed(text: string, columns: readonly MigrationCsvColumn[]): { rows: CsvRow[]; at: Array<MigrationCsvColumn | null> } | null {
    const known = new Map(columns.flatMap((c) => [c.en, c.bg].map((h) => [foldHeader(h), c] as const)));
    let best: { rows: CsvRow[]; at: Array<MigrationCsvColumn | null>; hits: number } | null = null;
    for (const delimiter of CSV_DELIMITERS) {
        const rows = splitRows(text, delimiter)?.filter((r) => r.cells.some((c) => c.trim() !== ''));
        if (!rows || rows.length === 0) continue;
        const at = rows[0].cells.map((c) => known.get(foldHeader(c)) ?? null);
        const hits = at.filter((c) => c !== null).length;
        if (!best || hits > best.hits) best = { rows, at, hits };
    }
    return best;
}

export function readMigrationCsv(kind: MigrationKind, bytes: Uint8Array, opts: { decimalSign: ',' | '.' }): MigrationCsvResult {
    if (bytes.length > MIGRATION_CSV_MAX_BYTES) return { ok: false, reason: 'TOO_LARGE' };
    let text: string;
    try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        return { ok: false, reason: 'NOT_UTF8' };
    }
    if (text.includes('\u0000')) return { ok: false, reason: 'NOT_UTF8' };
    if (text.trim() === '') return { ok: false, reason: 'EMPTY' };
    const columns = MIGRATION_CSV_COLUMNS[kind];
    const file = headed(text.replace(/\r(?!\n)/g, '\n'), columns);
    if (!file) return { ok: false, reason: 'QUOTE_OPEN' };
    const [head, ...lines] = file.rows;
    const unknown = head.cells.map((h) => h.trim()).filter((h, i) => h !== '' && file.at[i] === null);
    if (unknown.length > 0) return { ok: false, reason: 'HEADINGS_UNKNOWN', headings: unknown };
    const twice = head.cells.filter((_, i) => file.at[i] !== null && file.at.indexOf(file.at[i]) !== i);
    if (twice.length > 0) return { ok: false, reason: 'HEADINGS_TWICE', headings: twice.map((h) => h.trim()) };
    const missing = columns.filter((c) => c.needed && !file.at.includes(c));
    if (missing.length > 0) return { ok: false, reason: 'HEADINGS_MISSING', columns: missing.map((c) => c.key) };
    if (lines.length === 0) return { ok: false, reason: 'EMPTY' };

    const problems: MigrationCsvProblem[] = [];
    let count = 0;
    const wrong = (line: number, column: string | null, problem: MigrationCsvProblem['problem']) => {
        count += 1;
        if (problems.length < MIGRATION_CSV_PROBLEMS_SHOWN) problems.push({ line, column, problem });
    };
    const drafts: Draft[] = [];
    const seen = new Set<string>();
    const unread = new Set<string>();
    for (const { line, cells } of lines) {
        if (cells.some((c, i) => c.trim() !== '' && !file.at[i])) wrong(line, null, 'EXTRA_CELLS');
        const values = new Map<string, string | number | boolean>();
        file.at.forEach((column, i) => {
            const cell = (cells[i] ?? '').trim();
            if (!column || cell === '') return;
            const value = cellValue(column, cell, opts.decimalSign);
            if (value !== null) values.set(column.key, value);
            else {
                wrong(line, column.key, 'UNREADABLE');
                unread.add(`${line}:${column.key}`);
            }
        });
        const sourceId = String(values.get('sourceId') ?? '');
        values.delete('sourceId');
        const part = [...values].filter(([key]) => key.startsWith('components.')).map(([key, v]) => [key.slice('components.'.length), v]);
        const own = [...values].filter(([key]) => !key.includes('.'));
        const last = drafts[drafts.length - 1];
        // An asset with several parts has a line for each, one after the other.
        if (kind === 'ASSETS' && sourceId !== '' && last?.sourceId === sourceId) {
            for (const [key, v] of own) if (last.content[key] !== v) wrong(line, key, 'DIFFERS');
            (last.content.components as unknown[]).push(Object.fromEntries(part));
            last.partLines.push(line);
            continue;
        }
        if (sourceId === '') wrong(line, 'sourceId', 'MISSING');
        else if (!isSourceId(sourceId)) wrong(line, 'sourceId', 'UNREADABLE');
        else if (seen.has(sourceId)) wrong(line, 'sourceId', 'TWICE');
        seen.add(sourceId);
        const registrations = REGISTRATIONS.filter((r) => values.has(`${r}.registrationNumber`) || values.has(`${r}.validFrom`));
        drafts.push({
            sourceId, line, partLines: [line], registrations,
            content: {
                ...Object.fromEntries(own),
                ...(kind === 'ASSETS' ? { components: [Object.fromEntries(part)] } : {}),
                ...(registrations.length > 0 ? {
                    // A number is of the firm's own country unless the file says another.
                    registrations: registrations.map((r) => ({
                        registrationKind: r, countryCode: values.get(`${r}.countryCode`) ?? values.get('countryCode'),
                        registrationNumber: values.get(`${r}.registrationNumber`), validFrom: values.get(`${r}.validFrom`),
                    })),
                } : {}),
            },
        });
    }
    if (drafts.length > MIGRATION_ROWS_MAX) return { ok: false, reason: 'TOO_MANY' };
    for (const draft of drafts) {
        const read = readMigrationContent(kind, draft.content);
        if (!('problems' in read)) continue;
        for (const p of read.problems) {
            const { line, column } = placeOf(draft, p);
            // A cell that could not be read was named already.
            if (!unread.has(`${line}:${column}`)) wrong(line, column, p.problem === 'UNKNOWN_FIELD' ? 'UNREADABLE' : p.problem);
        }
    }
    if (count > 0) return { ok: false, reason: 'LINES', count, problems: [...problems].sort((a, b) => a.line - b.line) };
    return { ok: true, rows: drafts.map(({ sourceId, content }) => ({ sourceId, content })) };
}

// ─── Send it ─────────────────────────────────────────────────────────────

export interface MigrationCsvChunk { readonly fromLine: number; readonly rows: readonly MigrationCsvRow[] }

/**
 * The file in pieces the server takes. With `there` rows staged already, a piece
 * ends where they end: a piece sent again whole is answered as it was the first
 * time, and one that is half new is refused.
 */
export function migrationChunks(rows: readonly MigrationCsvRow[], from: { firstLine: number; there: number }): MigrationCsvChunk[] {
    const chunks: MigrationCsvChunk[] = [];
    const known = Math.max(0, from.there - from.firstLine + 1);
    for (let at = 0; at < rows.length;) {
        const end = Math.min(at + MIGRATION_STAGE_MAX, rows.length, at < known ? known : Infinity);
        chunks.push({ fromLine: from.firstLine + at, rows: rows.slice(at, end) });
        at = end;
    }
    return chunks;
}
