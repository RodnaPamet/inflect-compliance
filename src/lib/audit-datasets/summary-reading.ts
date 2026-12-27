/**
 * HOW THE SUMMARIES OF AN IMPORTED DATASET ARE READ (Infleqt Audit 6d). For the
 * inventory and profitability work (Phases 7 and 8), which show these figures
 * and judge by them.
 *
 *   - A sum is WHOLE only when as many lines were added up as there are. One
 *     that is not is shown as incomplete, and no margin is made of it.
 *   - "As at 31 December" is read by month: a dataset may go on past the end of
 *     the period, so an item's own last day can be in January. A day inside a
 *     month needs that month's lines as well.
 *   - What cannot be answered is refused by name, and never answered with the
 *     last figure there is: a month past the data, days that meet, a second
 *     opening balance. No figure then means the item has no lines, and only that.
 *   - An item in two units has no quantity that means anything. Its value is good.
 *
 * Amounts are decimal text and added exactly. Pure.
 */
import { dayBefore, fromMillionths, toMillionths, type DatasetKind } from './kinds';
import type { SummaryColumn } from './summaries';

type Days = 'firstOn' | 'lastOn' | 'lastInOn' | 'lastOutOn';
type Counts = Extract<SummaryColumn, `${string}Rows` | 'rowCount'>;

/** One item in one month. */
export type ItemMonth = { month: string; latestUnitValue: string | null; latestUnitValueOn: string | null; rowCount: number } & Record<Exclude<Counts, 'rowCount'>, number | null> &
    Record<Days | Exclude<SummaryColumn, Counts | Days>, string | null>;

/** What decides whether a dataset's figures reach a month, and may be added to another's. */
export interface SummarisedDataset {
    kind: DatasetKind;
    /** The days the auditor said it covers, both included. */
    periodStart: string | null;
    periodEnd: string;
    /** The first and the last day in it, an opening balance's too. */
    firstOn: string | null;
    lastOn: string | null;
    currency: string | null;
    vatBasis: string | null;
    /** It says what was in stock when it starts. */
    opens: boolean;
}

/** One item in one dataset. No months: it has no lines there. */
export interface ItemMonths {
    dataset: SummarisedDataset;
    unitKey: string | null;
    unitVariants: number;
    months: ItemMonth[];
}

export type NotAdded =
    /** Not of one kind, or a list as at one day. */
    | 'DATASETS_NOT_ALIKE'
    /** Their days meet, so a line in both would count twice. */
    | 'DATASETS_OVERLAP'
    /**
     * A later one starts from opening balances, which hold all that came before.
     * It is read on its own.
     */
    | 'DATASET_OPENS_AGAIN'
    | 'CURRENCIES_DIFFER'
    | 'VAT_BASES_DIFFER';
export type NotRead =
    | NotAdded
    /** The data begins after this month, ends before its last day, or has a gap before it. */
    | 'PERIOD_NOT_COVERED'
    | 'ITEM_HAS_SEVERAL_UNITS';

/** What was asked, or why it has no answer. */
export type Read<T> = { why: NotRead } | { why: null; found: T };

/** A figure and whether every line it should cover is in it. Null: no line has one, which is not zero. */
export interface Figure {
    value: string | null;
    whole: boolean;
}

/** A sum with the lines that had something to add, out of all of them. */
export function figure(sum: string | null, filled: number | null, rows: number): Figure {
    return { value: sum, whole: sum !== null && rows > 0 && filled === rows };
}

/** Exactly; what is not there adds nothing, and nothing at all is null. */
function add(...amounts: (string | null)[]): string | null {
    const given = amounts.filter((amount) => amount !== null);
    return given.length === 0 ? null : fromMillionths(given.reduce((sum, amount) => sum + toMillionths(amount), BigInt(0)));
}
const minus = (amount: string | null) => amount && fromMillionths(-toMillionths(amount));

/** Whoever divides by a quantity, or compares one, refuses this item by name. The datasets are compared too: pieces in one, boxes in the other. */
export const hasSeveralUnits = (parts: readonly Pick<ItemMonths, 'unitKey' | 'unitVariants'>[]) =>
    parts.some(({ unitVariants }) => unitVariants > 1) || new Set(parts.flatMap(({ unitKey }) => unitKey ?? [])).size > 1;

const inOrder = <T>(parts: readonly T[], of: (part: T) => SummarisedDataset) => [...parts].sort((a, b) => ((of(a).firstOn ?? '') < (of(b).firstOn ?? '') ? -1 : 1));

/** Why these datasets may not be added together; null when they may, or there is only one. */
export function whyNotAdded(datasets: readonly SummarisedDataset[]): NotAdded | null {
    if (datasets.length < 2) return null;
    const ordered = inOrder(datasets, (d) => d);
    const differ = (of: (d: SummarisedDataset) => string | null) => new Set(ordered.flatMap((d) => of(d) ?? [])).size > 1;
    if (differ((d) => d.kind) || ordered.some((d) => d.firstOn === null || d.lastOn === null)) return 'DATASETS_NOT_ALIKE';
    if (ordered.some((d, i) => i > 0 && d.firstOn! <= ordered[i - 1]!.lastOn!)) return 'DATASETS_OVERLAP';
    if (ordered.some((d, i) => i > 0 && d.opens)) return 'DATASET_OPENS_AGAIN';
    // One with no money in it has no currency, and its sums say that they are not whole.
    if (differ((d) => d.currency)) return 'CURRENCIES_DIFFER';
    return differ((d) => d.vatBasis) ? 'VAT_BASES_DIFFER' : null;
}

const lastDayOf = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
/** Those that have begun by then. The rest say nothing of that month. */
const begunBy = (parts: readonly ItemMonths[], day: string) =>
    inOrder(parts.filter(({ dataset: { periodStart, firstOn } }) => (periodStart ?? firstOn ?? day) <= day || (firstOn ?? '9') <= day), ({ dataset }) => dataset);

export interface Closing {
    /** `opening + in - out`. Without a value when the item is in several units. */
    quantity: Figure;
    /** The same at cost. */
    value: Figure;
    /** The last day anything came in or went out. */
    lastMovementOn: string | null;
    /** False: the data says nothing of what was there before it, so this is what changed since, not the stock. */
    fromOpening: boolean;
    /** The last day in the data. Shown beside the figure: the auditor's period may go on past the client's rows. */
    dataEndsOn: string | null;
}

const countedIn = (m: ItemMonth) => m.rowCount + (m.openingRows ?? 0);

/**
 * What an item's movements leave at the end of a month (`2025-12`), from one
 * dataset or from several that follow one another. `found` is null when they
 * reach that month and the item has no movement by then.
 */
export function closingAt(parts: readonly ItemMonths[], month: string): Read<Closing | null> {
    const end = lastDayOf(month);
    const begun = begunBy(parts, end);
    const datasets = begun.map(({ dataset }) => dataset);
    const why = datasets.some(({ kind }) => kind !== 'STOCK_MOVEMENTS') ? 'DATASETS_NOT_ALIKE' : whyNotAdded(datasets);
    if (why) return { why };
    const gap = datasets.some(({ periodStart }, i) => i > 0 && periodStart !== null && dayBefore(periodStart) > datasets[i - 1]!.periodEnd);
    if (datasets.length === 0 || gap || datasets.at(-1)!.periodEnd < end) return { why: 'PERIOD_NOT_COVERED' };

    const until = begun.flatMap(({ months }) => months).filter((m) => m.month <= month);
    // One file can do it too, with an opening balance for every month.
    if (until.some((m) => (m.openingRows ?? 0) > 0 && until.some((before) => before.month < m.month && countedIn(before) > 0))) return { why: 'DATASET_OPENS_AGAIN' };
    // Transfers inside the client move nothing.
    const counted = until.reduce((sum, m) => sum + countedIn(m), 0);
    if (counted === 0) return { why: null, found: null };
    const filled = (rows: 'quantityRows' | 'valueRows', opening: 'openingRows' | 'openingValueRows') => until.reduce((sum, m) => sum + (m[rows] ?? 0) + (m[opening] ?? 0), 0);
    const days = until.flatMap(({ lastOn }) => lastOn ?? []).sort();
    return {
        why: null,
        found: {
            quantity: hasSeveralUnits(begun)
                ? { value: null, whole: false }
                : // Every opening line has a quantity: a file without one is not imported.
                  figure(add(...until.flatMap((m) => [m.openingQuantity, m.quantityIn, minus(m.quantityOut)])), filled('quantityRows', 'openingRows'), counted),
            value: figure(add(...until.flatMap((m) => [m.openingValue, m.valueIn, minus(m.valueOut)])), filled('valueRows', 'openingValueRows'), counted),
            lastMovementOn: days.at(-1) ?? null,
            fromOpening: datasets.some(({ opens }) => opens),
            dataEndsOn: datasets.at(-1)!.lastOn,
        },
    };
}

/**
 * An item's unit cost, or price, in a month: the last one by its end, and whether
 * that is of an earlier month, which is then said.
 */
export function unitValueIn(parts: readonly ItemMonths[], month: string): Read<{ value: string; on: string; ofAnEarlierMonth: boolean } | null> {
    const begun = begunBy(parts, lastDayOf(month));
    const why = whyNotAdded(begun.map(({ dataset }) => dataset));
    // An opening balance is no purchase, so a second one changes no cost.
    if (why && why !== 'DATASET_OPENS_AGAIN') return { why };
    if (hasSeveralUnits(begun)) return { why: 'ITEM_HAS_SEVERAL_UNITS' };
    let last: { value: string; on: string } | null = null;
    // By its day: two datasets can share a month.
    for (const { month: of, latestUnitValue: value, latestUnitValueOn: on } of begun.flatMap(({ months }) => months))
        if (of <= month && value !== null && on !== null && (last === null || on > last.on)) last = { value, on };
    return { why: null, found: last && { ...last, ofAnEarlierMonth: last.on.slice(0, 7) !== month } };
}
