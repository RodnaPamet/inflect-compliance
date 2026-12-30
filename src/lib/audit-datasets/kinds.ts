/**
 * THE SPECIFICATION of the client data an audit firm imports (Infleqt Audit
 * 6a): per kind, its table, its columns in their one order, which are required,
 * and how a line's value is worked out. The insert, the hash, the check, the
 * seal and every reader derive from it.
 *
 * A canonical value is text: `-1234.5` (a point, no grouping, no zeros at the
 * end, at most 15 digits before it and 6 after), `2025-03-14`, or text as
 * `canonicalText` gives it, never empty. A blank is null.
 *
 * Pure.
 */
import { parseDay } from '@/lib/tabular/values';
import type { RowRefusalCode } from './refusals';

export const DATASET_KINDS = ['STOCK_LIST', 'STOCK_MOVEMENTS', 'SALES_LINES', 'PURCHASE_COSTS', 'PRICE_LIST'] as const;
export type DatasetKind = (typeof DATASET_KINDS)[number];

/** `OPENING` and `TRANSFER` never move the stock: counted as `IN`, an opening balance would double it. */
export const MOVEMENT_FLOWS = ['IN', 'OUT', 'TRANSFER', 'OPENING'] as const;

interface ColumnType {
    type: 'text' | 'date' | 'numeric' | 'flow';
    maxLength?: number;
}

/** Every column of every kind. The key order is the order of the specification. */
const COLUMNS = {
    itemCode: { type: 'text', maxLength: 100 },
    onDate: { type: 'date' },
    validFrom: { type: 'date' },
    flow: { type: 'flow' },
    quantity: { type: 'numeric' },
    unitCost: { type: 'numeric' },
    unitPrice: { type: 'numeric' },
    amount: { type: 'numeric' },
    costAmount: { type: 'numeric' },
    itemName: { type: 'text', maxLength: 300 },
    productGroup: { type: 'text', maxLength: 100 },
    unit: { type: 'text', maxLength: 100 },
    warehouse: { type: 'text', maxLength: 100 },
    docNo: { type: 'text', maxLength: 100 },
    movementType: { type: 'text', maxLength: 100 },
    lastMovementOn: { type: 'date' },
} as const satisfies Record<string, ColumnType>;
export type DatasetColumn = keyof typeof COLUMNS;

/** A line's value: the file's amount, or quantity × this price where it gives none. */
interface ValueTerm {
    amount: DatasetColumn;
    price: DatasetColumn;
}

export interface DatasetKindSpec {
    table: string;
    columns: readonly DatasetColumn[];
    required: readonly DatasetColumn[];
    /** One of these sets must be filled, on every line. */
    oneOf?: readonly (readonly DatasetColumn[])[];
    /** Revenue for sales, cost for the rest; a price list has none. */
    value: ValueTerm | null;
    /** The cost of what was sold: sales only. */
    costValue: ValueTerm | null;
}

const AT_COST: ValueTerm = { amount: 'amount', price: 'unitCost' };

export const DATASET_KIND_SPECS: Readonly<Record<DatasetKind, DatasetKindSpec>> = {
    STOCK_LIST: {
        table: 'AuditDatasetStockRow',
        columns: ['itemCode', 'quantity', 'unitCost', 'amount', 'itemName', 'productGroup', 'unit', 'warehouse', 'lastMovementOn'],
        required: ['itemCode', 'quantity'],
        value: AT_COST,
        costValue: null,
    },
    STOCK_MOVEMENTS: {
        table: 'AuditDatasetMovementRow',
        columns: ['itemCode', 'onDate', 'flow', 'quantity', 'unitCost', 'amount', 'itemName', 'productGroup', 'unit', 'warehouse', 'docNo', 'movementType'],
        required: ['itemCode', 'onDate', 'flow', 'quantity'],
        value: AT_COST,
        costValue: null,
    },
    SALES_LINES: {
        table: 'AuditDatasetSalesRow',
        columns: ['itemCode', 'onDate', 'quantity', 'unitCost', 'unitPrice', 'amount', 'costAmount', 'itemName', 'productGroup', 'unit', 'docNo'],
        required: ['itemCode', 'onDate', 'quantity'],
        oneOf: [['amount'], ['unitPrice']],
        value: { amount: 'amount', price: 'unitPrice' },
        costValue: { amount: 'costAmount', price: 'unitCost' },
    },
    PURCHASE_COSTS: {
        table: 'AuditDatasetCostRow',
        columns: ['itemCode', 'onDate', 'quantity', 'unitCost', 'amount', 'itemName', 'productGroup', 'unit', 'docNo'],
        required: ['itemCode', 'onDate'],
        oneOf: [['unitCost'], ['quantity', 'amount']],
        value: AT_COST,
        costValue: null,
    },
    PRICE_LIST: {
        table: 'AuditDatasetPriceRow',
        columns: ['itemCode', 'validFrom', 'unitPrice', 'itemName', 'productGroup', 'unit'],
        required: ['itemCode', 'unitPrice'],
        value: null,
        costValue: null,
    },
};

export function isDatasetKind(value: string): value is DatasetKind {
    return (DATASET_KINDS as readonly string[]).includes(value);
}

export function columnTypeOf(column: DatasetColumn): ColumnType['type'] {
    return COLUMNS[column].type;
}

/** The array type a column's values are inserted through. */
export function columnArrayType(column: DatasetColumn): string {
    const { type } = COLUMNS[column];
    return type === 'flow' ? 'text[]' : `${type}[]`;
}

/** The day a line is of, where its kind has one. */
export function dayColumnOf(kind: DatasetKind): DatasetColumn | null {
    return DATASET_KIND_SPECS[kind].columns.includes('onDate') ? 'onDate' : null;
}

/**
 * Whether a file with these columns can be this kind at all: every required one,
 * one whole set of the either-or, none the kind does not have, in order.
 */
export function columnsFitKind(kind: DatasetKind, present: readonly string[]): boolean {
    const spec = DATASET_KIND_SPECS[kind];
    const has = (column: DatasetColumn) => present.includes(column);
    return (
        spec.columns.filter(has).join() === present.join() &&
        spec.required.every(has) &&
        (spec.oneOf === undefined || spec.oneOf.some((set) => set.every(has)))
    );
}

// ─── A line's value ───
//
// Each line is rounded once, half away from zero, to 6 decimals, and summed
// exactly, so a total does not depend on order or grouping. Postgres's
// `round(numeric, 6)` rounds the same way; a test holds the two equal.

/** Quantity by price, whatever amount the file gives beside them. */
export const multipliedSql = ({ price }: ValueTerm) => `round("quantity" * "${price}", 6)`;

/** The value of a line in SQL, over the kind's table. NULL where nothing can be worked out. */
export function valueSql(term: ValueTerm): string {
    return `COALESCE("${term.amount}", ${multipliedSql(term)})`;
}

/**
 * What one piece costs, or sells for, on a line, in SQL over the kind's table:
 * the file's price, or amount / quantity. NULL on a return and on a correction
 * of a price, whose quantity is not above zero.
 */
export function unitValueSql(kind: DatasetKind): string {
    const { value } = DATASET_KIND_SPECS[kind];
    if (value === null) return '"unitPrice"';
    return `CASE WHEN "quantity" IS NULL OR "quantity" > 0 THEN COALESCE("${value.price}", round("${value.amount}" / "quantity", 6)) END`;
}

const MILLION = BigInt(1_000_000);
const HALF = BigInt(500_000);
const ZERO = BigInt(0);
/** 10^15 in millionths: a value this large does not fit, and is usually a barcode read as a quantity. */
const TOO_LARGE = BigInt(10) ** BigInt(21);

/** A canonical amount in whole millionths. */
export function toMillionths(value: string): bigint {
    const negative = value.charCodeAt(0) === 45;
    const start = negative ? 1 : 0;
    const point = value.indexOf('.');
    const digits = point === -1 ? `${value.slice(start)}000000` : value.slice(start, point) + value.slice(point + 1).padEnd(6, '0');
    const whole = BigInt(digits);
    return negative ? -whole : whole;
}

/** Whole millionths as a canonical amount. */
export function fromMillionths(value: bigint): string {
    const negative = value < ZERO;
    const digits = (negative ? -value : value).toString().padStart(7, '0');
    const decimals = digits.slice(-6).replace(/0{1,6}$/, '');
    return `${negative ? '-' : ''}${digits.slice(0, -6)}${decimals === '' ? '' : `.${decimals}`}`;
}

export type LineValue = { millionths: bigint; derived: boolean } | null;

/** The value of a line: `valueSql`, worked out here. */
export function lineValue(amount: string | null, quantity: string | null, price: string | null): LineValue {
    if (amount !== null) return { millionths: toMillionths(amount), derived: false };
    if (quantity === null || price === null) return null;
    const product = toMillionths(quantity) * toMillionths(price);
    const size = ((product < ZERO ? -product : product) + HALF) / MILLION;
    return { millionths: product < ZERO ? -size : size, derived: true };
}

// ─── A canonical line ───

const AMOUNT = /^-?(?:0|[1-9]\d{0,14})(?:\.\d{0,5}[1-9])?$/;
// Control characters, U+001E and U+001F among them, which part the cells in the hash.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

// Every mark that shows nothing by Unicode's own list, but the two that join letters in some languages.
const UNSEEN = /(?![\u200c\u200d])\p{Default_Ignorable_Code_Point}/gu;
// Blanks of any width, and any number of them: a page shows one. U+2800 is a sign with nothing on it.
const BLANKS = /[\p{Z}\u2800]+/gu;
// A name keeps its joiners. In a code they only hide.
const JOINER = /[\u200c\u200d]/;

/**
 * Text in its one form, so the same data has one hash and a code in the stock
 * list is the same code in the sales: `й` typed as one character and as two is
 * one word, a mark that shows nothing is no part of it, and blanks are one space.
 * Letters of two alphabets that look the same (`А` and `A`) stay two.
 */
export function canonicalText(text: string): string {
    return text.replace(UNSEEN, '').replace(BLANKS, ' ').trim().normalize('NFC');
}

/**
 * Whether a source gave a line as every source must: its kind's cells and no
 * more, nothing in a column that was not mapped (`presentColumns` leaves it
 * out), and text in its one form. If it did not, that is the source's fault and
 * not the file's: the hash would cover what the table does not hold.
 */
export function isGivenRight(kind: DatasetKind, presentColumns: readonly string[], values: readonly (string | null)[]): boolean {
    const { columns } = DATASET_KIND_SPECS[kind];
    return (
        values.length === columns.length &&
        columns.every((column, i) => {
            const value = values[i];
            if (typeof value !== 'string') return value === null;
            return presentColumns.includes(column) && (COLUMNS[column].type !== 'text' || value === canonicalText(value));
        })
    );
}

export interface LineProblem {
    column: DatasetColumn;
    code: RowRefusalCode;
}

/** What a dataset says it covers. `start` is null for a list, which shows one day. */
export interface DatasetPeriod {
    start: string | null;
    end: string;
}

export function dayBefore(day: string): string {
    const at = new Date(`${day}T00:00:00Z`);
    at.setUTCDate(at.getUTCDate() - 1);
    return at.toISOString().slice(0, 10);
}

/** Whether a line's day is in the period. An opening balance may be dated the day before it starts. */
export function isInPeriod(day: string, flow: string | null, { start, end }: DatasetPeriod): boolean {
    if (start === null) return true;
    return (day >= start || (flow === 'OPENING' && day === dayBefore(start))) && day <= end;
}

const NOTHING_WRONG: readonly LineProblem[] = [];

/**
 * Everything wrong with a canonical line of a dataset of this period. `values`
 * are the kind's columns, in order. Every source passes it, a file and a
 * connector alike.
 */
export function lineProblems(kind: DatasetKind, values: readonly (string | null)[], period: DatasetPeriod): readonly LineProblem[] {
    const spec = DATASET_KIND_SPECS[kind];
    let found: LineProblem[] | null = null;
    const say = (column: DatasetColumn, code: RowRefusalCode) => (found ??= []).push({ column, code });
    for (let i = 0; i < spec.columns.length; i++) {
        const column = spec.columns[i]!;
        const value = values[i];
        if (value === null || value === undefined) {
            if (spec.required.includes(column)) say(column, 'VALUE_MISSING');
            continue;
        }
        const code = valueProblem(COLUMNS[column], value);
        if (code) say(column, code);
    }
    const at = (column: DatasetColumn) => values[spec.columns.indexOf(column)] ?? null;
    if (spec.oneOf && !spec.oneOf.some((set) => set.every((column) => at(column) !== null))) say(spec.oneOf[0]![0]!, 'VALUE_MISSING');
    const day = dayColumnOf(kind) && at('onDate');
    // Whatever else is wrong, so that one correction of the file is enough. Of a
    // movement whose way is not known, only the day of an opening balance is let be.
    const flow = spec.columns.includes('flow') ? (at('flow') ?? 'OPENING') : null;
    if (day !== null && valueProblem(COLUMNS.onDate, day) === null && !isInPeriod(day, flow, period)) say('onDate', 'DATE_OUTSIDE_PERIOD');
    // A worked-out value needs each of its cells right.
    if (found) return found;
    for (const term of [spec.value, spec.costValue]) {
        if (term === null) continue;
        const value = lineValue(at(term.amount), at('quantity'), at(term.price));
        if (value && (value.millionths >= TOO_LARGE || value.millionths <= -TOO_LARGE)) say(term.price, 'NUMBER_TOO_LARGE');
    }
    return found ?? NOTHING_WRONG;
}

function valueProblem(column: ColumnType, value: string): RowRefusalCode | null {
    switch (column.type) {
        case 'numeric':
            return AMOUNT.test(value) && value !== '-0' ? null : 'NOT_A_NUMBER';
        case 'date': {
            const day = parseDay(value, 'yyyy-mm-dd');
            return day.ok && day.value === value ? null : 'NOT_A_DATE';
        }
        case 'flow':
            return (MOVEMENT_FLOWS as readonly string[]).includes(value) ? null : 'MOVEMENT_TYPE_UNKNOWN';
        case 'text':
            if (value === '') return 'VALUE_MISSING';
            if (value.length > column.maxLength!) return 'TEXT_TOO_LONG';
            return CONTROL.test(value) || (column !== COLUMNS.itemName && JOINER.test(value)) ? 'TEXT_HAS_CONTROL_CHARACTERS' : null;
    }
}
