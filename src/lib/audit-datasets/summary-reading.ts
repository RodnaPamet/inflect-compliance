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
 *   - An item in two units has no quantity that means anything. Its value is good.
 *
 * Amounts are decimal text and added exactly. Pure.
 */
import { fromMillionths, toMillionths } from './kinds';
import type { SummaryColumn } from './summaries';

type Days = 'firstOn' | 'lastOn' | 'lastInOn' | 'lastOutOn';
type Counts = Extract<SummaryColumn, `${string}Rows` | 'rowCount'>;

/** One item in one month. */
export type ItemMonth = { month: string; latestUnitValue: string | null; latestUnitValueOn: string | null; rowCount: number } & Record<Exclude<Counts, 'rowCount'>, number | null> &
    Record<Days | Exclude<SummaryColumn, Counts | Days>, string | null>;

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

export interface Closing {
    /** `opening + in - out`. */
    quantity: Figure;
    /** The same at cost. */
    value: Figure;
    /** The last day anything came in or went out. */
    lastMovementOn: string | null;
}

/** What an item's movements leave at the end of a month (`2025-12`). Null when it has none by then. */
export function closingAt(months: readonly ItemMonth[], month: string): Closing | null {
    const until = months.filter((m) => m.month <= month);
    // Transfers inside the client move nothing.
    const counted = until.reduce((sum, m) => sum + m.rowCount + (m.openingRows ?? 0), 0);
    if (counted === 0) return null;
    const filled = (rows: 'quantityRows' | 'valueRows', opening: 'openingRows' | 'openingValueRows') => until.reduce((sum, m) => sum + (m[rows] ?? 0) + (m[opening] ?? 0), 0);
    const days = until.flatMap(({ lastOn }) => (lastOn === null ? [] : [lastOn])).sort();
    return {
        // Every opening line has a quantity: a file without one is not imported.
        quantity: figure(add(...until.flatMap((m) => [m.openingQuantity, m.quantityIn, minus(m.quantityOut)])), filled('quantityRows', 'openingRows'), counted),
        value: figure(add(...until.flatMap((m) => [m.openingValue, m.valueIn, minus(m.valueOut)])), filled('valueRows', 'openingValueRows'), counted),
        lastMovementOn: days.at(-1) ?? null,
    };
}

/** An item's unit cost, or price, in a month: that month's last one, or else the last before it, which is then said. */
export function unitValueIn(months: readonly ItemMonth[], month: string): { value: string; on: string; ofAnEarlierMonth: boolean } | null {
    let found: ItemMonth | null = null;
    for (const m of months) if (m.month <= month && m.latestUnitValue !== null && (found === null || m.month > found.month)) found = m;
    return found && { value: found.latestUnitValue!, on: found.latestUnitValueOn!, ofAnEarlierMonth: found.month !== month };
}

/** Whoever divides by a quantity, or compares one, refuses this item by name. */
export const hasSeveralUnits = (item: { unitVariants: number }) => item.unitVariants > 1;

/**
 * Whether two datasets of one kind may be added together: only when their days
 * do not meet, or a line in both would count twice. A list as at one day has no
 * days in it and is never added to another.
 */
export function mayBeAdded(a: { firstOn: string | null; lastOn: string | null }, b: { firstOn: string | null; lastOn: string | null }): boolean {
    if (a.firstOn === null || a.lastOn === null || b.firstOn === null || b.lastOn === null) return false;
    return a.lastOn < b.firstOn || b.lastOn < a.firstOn;
}
