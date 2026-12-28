/**
 * WHAT IS IN THE SUMMARIES of an imported dataset (Infleqt Audit 6d): each
 * figure, per kind, as an aggregate over its lines. The insert derives from it;
 * `summary-reading.ts` says how a figure may be read.
 *
 *   - A figure its kind does not have is NULL, its count too, and so is a sum over
 *     nothing. Neither is ever zero.
 *   - `...Rows` counts the lines a sum is of. A sum skips a blank, so alone it
 *     hides one.
 *   - Of movements, only `IN` and `OUT` count as lines, move the stock and have a
 *     last day. Opening balances and internal transfers are added up apart.
 *   - The latest of two on one day is the one further down the file.
 *
 * Pure.
 */
import { DATASET_KIND_SPECS, unitValueSql, valueSql, type DatasetKind } from './kinds';
import { DATASET_SUMMARY_CUT_OFFS, DATASET_SUMMARY_TRIES } from './limits';

/** Kinds whose lines have a day: they are summed by month too. */
export const isSummedByMonth = (kind: DatasetKind) => DATASET_KIND_SPECS[kind].columns.includes('onDate');

export const SUMMARY_STATUSES = ['PENDING', 'READY', 'PARTIAL', 'FAILED'] as const;
export type SummaryStatus = (typeof SUMMARY_STATUSES)[number];

/** Why one is `PARTIAL` (the first) or `FAILED`. */
export type SummaryFailureCode =
    | 'TOO_MANY_ITEM_MONTHS'
    | 'DOES_NOT_ADD_UP'
    /** Run after run was cut off. */
    | 'STOPPED_REPEATEDLY'
    | 'UNEXPECTED';

/** Whether the sweep asks for a failed one again. When it does not, a person may. */
export const isTriedAgain = (d: { summaryStatus: string | null; summaryTries: number; summaryCutOffs: number }) =>
    d.summaryStatus === 'FAILED' && d.summaryTries < DATASET_SUMMARY_TRIES && d.summaryCutOffs < DATASET_SUMMARY_CUT_OFFS;

/** How a column is added up again from what was added up by month. */
const COLUMNS = {
    rowCount: 'sum',
    quantity: 'sum',
    quantityRows: 'sum',
    value: 'sum',
    valueRows: 'sum',
    costValue: 'sum',
    costRows: 'sum',
    quantityIn: 'sum',
    quantityOut: 'sum',
    valueIn: 'sum',
    valueOut: 'sum',
    openingRows: 'sum',
    openingQuantity: 'sum',
    openingValue: 'sum',
    openingValueRows: 'sum',
    transferRows: 'sum',
    transferQuantity: 'sum',
    transferValue: 'sum',
    transferValueRows: 'sum',
    firstOn: 'min',
    lastOn: 'max',
    lastInOn: 'max',
    lastOutOn: 'max',
} as const;
export type SummaryColumn = keyof typeof COLUMNS;
export const SUMMARY_COLUMNS = Object.keys(COLUMNS) as SummaryColumn[];

/** No quantity of a group: it would add pieces to kilograms. */
export const GROUP_COLUMNS: readonly SummaryColumn[] = ['rowCount', 'value', 'valueRows', 'costValue', 'costRows', 'valueIn', 'valueOut', 'openingRows', 'openingValue', 'openingValueRows', 'transferRows', 'transferValue', 'transferValueRows'];

/** A day as a number. A price with no first day is older than any. */
const NO_DAY = -1_000_000;
const dayNumber = (day: string) => `COALESCE(${day} - DATE '1970-01-01', ${NO_DAY})::numeric`;

/** The day and the value `latestSql` found, from the array it gives. */
export const LATEST_VALUE = '"latest"[3]';
export const LATEST_DAY = `DATE '1970-01-01' + NULLIF("latest"[1], ${NO_DAY})::int`;

/** The greatest of [day, line, value]: the latest value in one pass, without sorting millions of lines. */
const latestSql = (day: string, line: string, value: string) => `max(ARRAY[${dayNumber(day)}, ${line}::numeric, ${value}]) FILTER (WHERE ${value} IS NOT NULL)`;

export interface KindFigures {
    /** Over the kind's lines; null where the kind has no such figure. */
    columns: Record<SummaryColumn, string | null>;
    /** The last unit cost or price, as `LATEST_VALUE` and `LATEST_DAY` read it. */
    latest: string | null;
    /** What one piece costs or sells for on a line, where that line counts. */
    unitValue: string;
}

const NONE = Object.fromEntries(SUMMARY_COLUMNS.map((column) => [column, null])) as Record<SummaryColumn, null>;

export function figuresOf(kind: DatasetKind): KindFigures {
    const spec = DATASET_KIND_SPECS[kind];
    const [value, costValue] = [spec.value && valueSql(spec.value), spec.costValue && valueSql(spec.costValue)];
    const sum = (what: string, where?: string) => `sum(${what})${where ? ` FILTER (WHERE ${where})` : ''}`;
    const count = (what: string, where?: string) => `count(${what})${where ? ` FILTER (WHERE ${where})` : ''}::int`;
    const last = (where?: string) => `max("onDate")${where ? ` FILTER (WHERE ${where})` : ''}`;
    const unitValue = kind === 'STOCK_MOVEMENTS' ? `CASE WHEN "flow" = 'IN' THEN ${unitValueSql(kind)} END` : unitValueSql(kind);
    const common = {
        ...NONE,
        rowCount: count('*'),
        ...(spec.columns.includes('quantity') ? { quantity: sum('"quantity"'), quantityRows: count('"quantity"') } : {}),
        ...(value ? { value: sum(value), valueRows: count(value) } : {}),
        ...(costValue ? { costValue: sum(costValue), costRows: count(costValue) } : {}),
    };
    switch (kind) {
        case 'STOCK_LIST':
            return { columns: common, latest: null, unitValue };
        case 'PRICE_LIST':
            return { columns: common, latest: latestSql('"validFrom"', '"lineNo"', unitValue), unitValue };
        case 'SALES_LINES':
            return { columns: { ...common, firstOn: 'min("onDate")', lastOn: last(), lastOutOn: last('"quantity" > 0') }, latest: latestSql('"onDate"', '"lineNo"', unitValue), unitValue };
        case 'PURCHASE_COSTS':
            return { columns: { ...common, firstOn: 'min("onDate")', lastOn: last(), lastInOn: last('"quantity" IS NULL OR "quantity" > 0') }, latest: latestSql('"onDate"', '"lineNo"', unitValue), unitValue };
        case 'STOCK_MOVEMENTS': {
            const [moving, came, went, opening, transfer] = [`"flow" IN ('IN', 'OUT')`, `"flow" = 'IN'`, `"flow" = 'OUT'`, `"flow" = 'OPENING'`, `"flow" = 'TRANSFER'`];
            return {
                columns: {
                    ...common,
                    rowCount: count('*', moving),
                    quantity: sum('"quantity"', moving),
                    quantityRows: count('"quantity"', moving),
                    value: sum(value!, moving),
                    valueRows: count(value!, moving),
                    quantityIn: sum('"quantity"', came),
                    // What went out is stored below zero.
                    quantityOut: `-${sum('"quantity"', went)}`,
                    valueIn: sum(value!, came),
                    valueOut: `-${sum(value!, went)}`,
                    openingRows: count('*', opening),
                    openingQuantity: sum('"quantity"', opening),
                    openingValue: sum(value!, opening),
                    openingValueRows: count(value!, opening),
                    transferRows: count('*', transfer),
                    transferQuantity: sum('"quantity"', transfer),
                    transferValue: sum(value!, transfer),
                    transferValueRows: count(value!, transfer),
                    // A line that only corrects a cost moves nothing.
                    firstOn: `min("onDate") FILTER (WHERE ${moving} AND "quantity" <> 0)`,
                    lastOn: last(`${moving} AND "quantity" <> 0`),
                    lastInOn: last(`${came} AND "quantity" > 0`),
                    lastOutOn: last(`${went} AND "quantity" < 0`),
                },
                latest: latestSql('"onDate"', '"lineNo"', unitValue),
                unitValue,
            };
        }
    }
}

/** A column over an item's months, and the latest of theirs: each month has one, so no two are of one day. */
export function rolledUp(column: SummaryColumn): string {
    const sum = `sum("${column}")`;
    return COLUMNS[column] === 'sum' ? (column.endsWith('Rows') || column === 'rowCount' ? `${sum}::int` : sum) : `${COLUMNS[column]}("${column}")`;
}
export const LATEST_ROLLED_UP = latestSql('"latestUnitValueOn"', '0', '"latestUnitValue"');

/** A unit as it is compared: `Бр.` and `бр` are one. */
export const UNIT_KEY = `translate(lower("unit"), E'. \\u00a0', '')`;
