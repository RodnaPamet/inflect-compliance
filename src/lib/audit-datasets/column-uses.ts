/**
 * WHAT AN AUDIT'S IMPORTED DATA IS ENOUGH FOR (Infleqt Audit 7a). A column can be
 * absent from a file, a file from an audit, and its rows can have been removed.
 * Each piece of the inventory work then says what it lacks, by name. It never
 * goes on as if what is missing were zero.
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
    | 'DATASET_LINES_REMOVED'
    /** No item with a value above zero. Never judged by the total: +500 and -500 add up to nothing. */
    | 'STOCK_VALUE_MISSING'
    | 'NO_PLACE_COLUMN'
    | 'NO_PRICE_TO_COMPARE'
    | 'NO_MOVEMENT_DATES'
    | 'PERIOD_NOT_COVERED'
    | 'NO_MOVEMENTS'
    | 'DOCUMENT_NUMBER_MISSING';

/** One dataset of an audit, as far as its use depends on it. */
export interface DatasetFacts {
    id: string;
    kind: DatasetKind;
    status: string;
    summaryStatus: string | null;
    linesRemoved: boolean;
    presentColumns: readonly string[];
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
    /** It can be done, but not in every way: a count that cannot be drawn by value, or by place. */
    without: NotEnough[];
}

/** Whether the items of a stock list can be read at all. */
export function whyNoItems(dataset: Pick<DatasetFacts, 'kind' | 'status' | 'summaryStatus'>): NotEnough | null {
    if (dataset.kind !== 'STOCK_LIST') return 'NOT_A_STOCK_LIST';
    if (dataset.status !== 'COMPLETE') return 'DATASET_NOT_COMPLETE';
    return dataset.summaryStatus === 'READY' ? null : 'DATASET_NOT_SUMMARISED';
}

/** Why an audit has no list to work from: one is on its way, or none was imported. */
export function whyNoStockList(datasets: readonly Pick<DatasetFacts, 'kind' | 'status'>[]): NotEnough {
    return datasets.some(({ kind, status }) => kind === 'STOCK_LIST' && isRunningDataset(status)) ? 'DATASET_NOT_COMPLETE' : 'NO_STOCK_LIST';
}

/** The next day, for "around the end of the period". */
function dayAfter(day: string): string {
    const at = new Date(`${day}T00:00:00Z`);
    at.setUTCDate(at.getUTCDate() + 1);
    return at.toISOString().slice(0, 10);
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

const has = (dataset: DatasetFacts, column: string) => dataset.presentColumns.includes(column);

/** What each piece of the inventory work can do with this list and the audit's other data. */
export function inventoryReadiness(list: StockListFacts | null, datasets: readonly DatasetFacts[]): Readiness[] {
    const say = (procedure: InventoryProcedure, why: NotEnough | null, without: NotEnough[] = []): Readiness => ({ procedure, why, without: why === null ? without : [] });
    const unread = list === null ? whyNoStockList(datasets) : whyNoItems(list);
    if (list === null || unread !== null) return INVENTORY_PROCEDURES.map((procedure) => say(procedure, unread));

    const of = (...kinds: DatasetKind[]) => datasets.filter(({ kind }) => kinds.includes(kind));
    const movements = of('STOCK_MOVEMENTS');
    const day = list.periodEnd;
    const starts = (dataset: DatasetFacts) => dataset.periodStart ?? dataset.periodEnd;

    // The list's own arithmetic, quantity by price against amount, needs its rows.
    const ownArithmetic = has(list, 'unitCost') && has(list, 'amount') && !list.linesRemoved;
    // Its own date of the last movement is in the summary, which stays.
    const ownDates = has(list, 'lastMovementOn');

    return [
        say('COUNT', list.linesRemoved ? 'DATASET_LINES_REMOVED' : null, [
            ...(list.hasValue ? [] : (['STOCK_VALUE_MISSING'] as const)),
            ...(has(list, 'warehouse') ? [] : (['NO_PLACE_COLUMN'] as const)),
        ]),
        say('VALUATION', !list.hasValue ? 'STOCK_VALUE_MISSING' : ownArithmetic ? null : whyNone(of('PRICE_LIST', 'SALES_LINES', 'PURCHASE_COSTS'), 'NO_PRICE_TO_COMPARE')),
        say('SLOW_MOVING', ownDates ? null : whyNone(movements, 'NO_MOVEMENT_DATES', (m) => (starts(m) <= day && m.periodEnd >= day ? null : 'PERIOD_NOT_COVERED'))),
        say(
            'CUT_OFF',
            // Rows on either side of the day will do: a file of January alone shows what was booked too late.
            whyNone(movements, 'NO_MOVEMENTS', (m) => (!has(m, 'docNo') ? 'DOCUMENT_NUMBER_MISSING' : starts(m) <= dayAfter(day) && m.periodEnd >= day ? null : 'PERIOD_NOT_COVERED')),
        ),
    ];
}
