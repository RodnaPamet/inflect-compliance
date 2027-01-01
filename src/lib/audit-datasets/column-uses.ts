/**
 * WHAT AN AUDIT'S IMPORTED DATA IS ENOUGH FOR (Infleqt Audit 7a). A column can be
 * absent from a file, a file from an audit, and its rows can have been removed.
 * Each piece of the inventory work then says what it lacks, by name. It never
 * goes on as if what is missing were zero. A column that is there but blank on
 * every row is missing too.
 *
 * One stock list is chosen and everything is judged for its day.
 *
 * Pure. The pages and the usecases both ask it.
 */
import type { DatasetKind } from './kinds';
import { isRunningDataset } from './statuses';

export const INVENTORY_PROCEDURES = ['COUNT', 'VALUATION', 'SLOW_MOVING', 'CUT_OFF'] as const;
export type InventoryProcedure = (typeof INVENTORY_PROCEDURES)[number];

export type NotEnough =
    | 'NO_STOCK_LIST'
    | 'NOT_A_STOCK_LIST'
    | 'DATASET_NOT_COMPLETE'
    | 'DATASET_NOT_SUMMARISED'
    /** Its adding up failed and nothing tries it again by itself: a person has to ask for it. */
    | 'DATASET_SUMMARY_FAILED'
    | 'DATASET_LINES_REMOVED'
    /** No item with a value above zero. Never judged by the total: +500 and -500 add up to nothing. */
    | 'STOCK_VALUE_MISSING'
    | 'NO_PLACE_COLUMN'
    | 'NO_PRICE_TO_COMPARE'
    | 'NO_MOVEMENT_DATES'
    | 'PERIOD_NOT_COVERED'
    /** They reach the list's day but begin less than a year before it. Said beside "enough", never instead of it. */
    | 'MOVEMENTS_UNDER_A_YEAR'
    | 'NO_MOVEMENTS'
    | 'DOCUMENT_NUMBER_MISSING'
    /** Margin (8a): no file of sales whose rows can be read. */
    | 'NO_SALES'
    /** Margin (8a): the sales give no cost on any line, and no purchase costs can be read beside them. */
    | 'NO_COST';

/** One dataset of an audit, as far as its use depends on it. */
export interface DatasetFacts {
    id: string;
    kind: DatasetKind;
    status: string;
    summaryStatus: string | null;
    /** Its summary failed, and nothing tries it again by itself (`isTriedAgain`). */
    summaryGivenUp: boolean;
    linesRemoved: boolean;
    /** What the file says of at least one row. A column that is blank from top to bottom says nothing (`filledColumns`). */
    filledColumns: readonly string[];
    periodStart: string | null;
    periodEnd: string;
}

export interface StockListFacts extends DatasetFacts {
    /** Whether any item is worth more than zero. */
    hasValue: boolean;
}

export interface Readiness {
    procedure: InventoryProcedure;
    /** Null: the data is enough. */
    why: NotEnough | null;
    /** It can be done, but not in every way: a count that cannot be drawn by value or by place, a valuation without a price. */
    without: NotEnough[];
}

/** The columns of a file that hold anything. `blankCells` counts the empty cells of each, as the import found them. */
export function filledColumns(presentColumns: readonly string[], blankCells: unknown, rows: number): string[] {
    const blank = (typeof blankCells === 'object' && blankCells !== null ? blankCells : {}) as Record<string, unknown>;
    return presentColumns.filter((column) => !(typeof blank[column] === 'number' && blank[column] >= rows));
}

/** Whether the items of a stock list can be read at all. */
export function whyNoItems(dataset: Pick<DatasetFacts, 'kind' | 'status' | 'summaryStatus' | 'summaryGivenUp'>): NotEnough | null {
    if (dataset.kind !== 'STOCK_LIST') return 'NOT_A_STOCK_LIST';
    if (dataset.status !== 'COMPLETE') return 'DATASET_NOT_COMPLETE';
    if (dataset.summaryStatus === 'READY') return null;
    return dataset.summaryGivenUp ? 'DATASET_SUMMARY_FAILED' : 'DATASET_NOT_SUMMARISED';
}

/** Why an audit has no list to work from: one is on its way, or none was imported. */
export function whyNoStockList(datasets: readonly Pick<DatasetFacts, 'kind' | 'status'>[]): NotEnough {
    return datasets.some(({ kind, status }) => kind === 'STOCK_LIST' && isRunningDataset(status)) ? 'DATASET_NOT_COMPLETE' : 'NO_STOCK_LIST';
}

/** So many days later, or earlier. */
function shiftDay(day: string, days: number): string {
    const at = new Date(`${day}T00:00:00Z`);
    at.setUTCDate(at.getUTCDate() + days);
    return at.toISOString().slice(0, 10);
}
const startOf = (dataset: DatasetFacts) => dataset.periodStart ?? dataset.periodEnd;

/** Stock not issued since this many days before the list's day is called obsolete (owner decision 200). */
const YEAR = 365;

/** Whether these files together, without a gap back from `day`, show a whole year: an item in none of them then has not moved for one. */
function coverAYear(files: readonly DatasetFacts[], day: string): boolean {
    let from = shiftDay(day, 1);
    for (;;) {
        const before = shiftDay(from, -1);
        const starts = files.filter((file) => file.periodEnd >= before && startOf(file) < from).map(startOf);
        if (starts.length === 0) return from <= shiftDay(day, 1 - YEAR);
        from = starts.reduce((a, b) => (a < b ? a : b));
    }
}

/**
 * The first of these that will do, or what the nearest one lacks: rows that were
 * removed can be imported again, which is less than a file nobody has.
 */
function whyNone<T extends DatasetFacts>(of: readonly T[], none: NotEnough, lacks: (dataset: T) => NotEnough | null = () => null): NotEnough | null {
    const found = of.filter(({ status }) => status === 'COMPLETE').map((dataset) => (dataset.linesRemoved ? 'DATASET_LINES_REMOVED' : lacks(dataset)));
    if (found.includes(null)) return null;
    if (of.some(({ status }) => isRunningDataset(status))) return 'DATASET_NOT_COMPLETE';
    return found.find((why) => why !== 'DATASET_LINES_REMOVED') ?? found[0] ?? none;
}

const has = (dataset: DatasetFacts, column: string) => dataset.filledColumns.includes(column);

/** What each piece of the inventory work can do with this list and the audit's other data. */
export function inventoryReadiness(list: StockListFacts | null, datasets: readonly DatasetFacts[]): Readiness[] {
    const say = (procedure: InventoryProcedure, why: NotEnough | null, without: NotEnough[] = []): Readiness => ({ procedure, why, without: why === null ? without : [] });
    const unread = list === null ? whyNoStockList(datasets) : whyNoItems(list);
    if (list === null || unread !== null) return INVENTORY_PROCEDURES.map((procedure) => say(procedure, unread));

    const of = (...kinds: DatasetKind[]) => datasets.filter(({ kind }) => kinds.includes(kind));
    const movements = of('STOCK_MOVEMENTS');
    const day = list.periodEnd;

    const prices = whyNone(of('PRICE_LIST', 'SALES_LINES', 'PURCHASE_COSTS'), 'NO_PRICE_TO_COMPARE');
    // The list's own arithmetic, quantity by price against amount, needs its rows. It says nothing of what the goods can be sold for.
    const ownArithmetic = has(list, 'unitCost') && has(list, 'amount') && !list.linesRemoved;
    // Its own date of the last movement is in the summary, which stays.
    const ownDates = has(list, 'lastMovementOn');

    return [
        say('COUNT', list.linesRemoved ? 'DATASET_LINES_REMOVED' : null, [
            ...(list.hasValue ? [] : (['STOCK_VALUE_MISSING'] as const)),
            ...(has(list, 'warehouse') ? [] : (['NO_PLACE_COLUMN'] as const)),
        ]),
        say('VALUATION', !list.hasValue ? 'STOCK_VALUE_MISSING' : ownArithmetic ? null : prices, prices === null ? [] : ['NO_PRICE_TO_COMPARE']),
        say(
            'SLOW_MOVING',
            ownDates ? null : whyNone(movements, 'NO_MOVEMENT_DATES', (m) => (startOf(m) <= day && m.periodEnd >= day ? null : 'PERIOD_NOT_COVERED')),
            ownDates || coverAYear(movements.filter(({ status, linesRemoved }) => status === 'COMPLETE' && !linesRemoved), day) ? [] : ['MOVEMENTS_UNDER_A_YEAR'],
        ),
        say(
            'CUT_OFF',
            // Rows on either side of the day will do: a file of January alone shows what was booked too late.
            whyNone(movements, 'NO_MOVEMENTS', (m) => (!has(m, 'docNo') ? 'DOCUMENT_NUMBER_MISSING' : startOf(m) <= shiftDay(day, 1) && m.periodEnd >= day ? null : 'PERIOD_NOT_COVERED')),
        ),
    ];
}

/** Whether a file of sales gives a cost on any line: a cost amount, or a unit cost to multiply. */
export const salesHaveCost = (sales: DatasetFacts) => has(sales, 'costAmount') || has(sales, 'unitCost');

/**
 * What the audit's data is enough for in a margin (8a): sales whose rows can be read, and a
 * cost, on the lines or from purchases beside them. A file whose lines were removed cannot
 * be read again: its summary has no cost from purchases.
 */
export function marginReadiness(datasets: readonly DatasetFacts[]): { why: NotEnough | null } {
    const sales = whyNone(datasets.filter(({ kind }) => kind === 'SALES_LINES'), 'NO_SALES');
    if (sales !== null) return { why: sales };
    const readable = datasets.filter(({ kind, status, linesRemoved }) => kind === 'SALES_LINES' && status === 'COMPLETE' && !linesRemoved);
    const purchases = whyNone(datasets.filter(({ kind }) => kind === 'PURCHASE_COSTS'), 'NO_COST');
    return { why: readable.some(salesHaveCost) || purchases === null ? null : 'NO_COST' };
}
