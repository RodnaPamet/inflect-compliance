/**
 * A margin beside an earlier year's (Infleqt Audit 8d; owner decisions 2027-01-01): what two
 * margin runs of one client are compared on, and what a difference between them is. Both runs
 * are taken whole, whatever periods each was made by: each product's and each product group's
 * revenue, margin and margin rate this year beside the earlier year's. A rate that moved by the
 * later run's sharp points or more is marked, by the same rule a sharp move between two periods
 * is (`marginMove`). Pure: the statement of the products repeats `isMoved`'s arithmetic.
 */
import { fromMillionths, toMillionths } from '@/lib/audit-datasets/kinds';
import { marginMove, marginPercent, type MarginFigure, type MarginFigures, type MarginParameters } from './margin';

/** Which products of a comparison are listed: all of them, those marked, or those in one year only. */
export const COMPARE_WHICH = ['ALL', 'MOVED', 'LATER_ONLY', 'EARLIER_ONLY'] as const;
export type CompareWhich = (typeof COMPARE_WHICH)[number];

/**
 * Why a product or a group is in one year only, as far as that year's run can tell:
 *   - `NOT_SOLD`: the run lists every product (or shows every group), so it sold none of it;
 *   - `NOT_LISTED`: the run keeps only its largest, so it may have sold some and not listed it;
 *   - `NOT_CHOSEN`: the run was made over chosen groups, so it did not look.
 */
export const ABSENT_BECAUSE = ['NOT_SOLD', 'NOT_LISTED', 'NOT_CHOSEN'] as const;
export type AbsentBecause = (typeof ABSENT_BECAUSE)[number];

/** How an amount of the earlier run becomes one of the later: × `up` ÷ `down`, the fixed rate of the lev and the euro, else 1. */
export interface CompareRate {
    up: string;
    down: string;
}

export interface ComparedFigure {
    revenue: string;
    cost: string;
    margin: string | null;
    lines: number;
    revenueLines: number;
    costedLines: number;
    purchaseCostedLines: number;
    quantity: string;
}

/** One product or group of both years. Amounts of the earlier year are in the later year's currency. */
export interface ComparedRow<Key> {
    key: Key;
    later: ComparedFigure | null;
    earlier: ComparedFigure | null;
    /** Of the one year it is missing from, why. Null when in both. */
    absent: null | { from: 'LATER' | 'EARLIER'; because: AbsentBecause };
    /** The margin rate of the later year less the earlier's, in points to one decimal. Null without both rates. */
    movePoints: string | null;
    /** Whether the rate moved by the sharp points or more. */
    moved: boolean;
}

const ZERO = BigInt(0);
const TWO = BigInt(2);

/** `amount × up ÷ down` in whole millionths, half away from zero. */
export function convertAmount(amount: string, rate: CompareRate): string {
    if (rate.up === rate.down) return amount;
    // A rate, not a line's value: bound first, so only `kinds.ts` multiplies what a line is worth.
    const [value, up, d] = [toMillionths(amount), toMillionths(rate.up), toMillionths(rate.down)];
    const n = value * up;
    return fromMillionths((TWO * n + (n < ZERO ? -d : n > ZERO ? d : ZERO)) / (TWO * d));
}

/** A figure of the earlier year in the later year's currency: its revenue and cost each converted, and its margin what is left of them. */
export function convertFigure<F extends Pick<MarginFigure, 'revenue' | 'cost' | 'margin'>>(figure: F, rate: CompareRate): F {
    if (rate.up === rate.down) return figure;
    const [revenue, cost] = [convertAmount(figure.revenue, rate), convertAmount(figure.cost, rate)];
    return { ...figure, revenue, cost, margin: figure.margin === null ? null : fromMillionths(toMillionths(revenue) - toMillionths(cost)) };
}

/**
 * Whether a margin rate moved by `sharpPoints` or more from one year to the other, and by how
 * much, in points to one decimal. A rate is asked of the figures as the runs stored them, before
 * any conversion: a rate has no currency.
 */
export function isMoved(earlier: MarginFigure, later: MarginFigure, sharpPoints: string): { moved: boolean; movePoints: string | null } {
    const [before, after] = [marginPercent(earlier).percent, marginPercent(later).percent];
    const move = marginMove(earlier, later, sharpPoints);
    if (move === null || before === null || after === null) return { moved: false, movePoints: null };
    const tenths = (toMillionths(after) - toMillionths(before)) / BigInt(100_000);
    const sign = tenths < ZERO ? '-' : '';
    const whole = tenths < ZERO ? -tenths : tenths;
    return { moved: move.sharp, movePoints: `${sign}${whole / BigInt(10)}.${whole % BigInt(10)}` };
}

/** Why a product is missing from a run's list, from what the run says of itself. */
export function productAbsentBecause(figures: MarginFigures, parameters: MarginParameters): AbsentBecause {
    if (parameters.groups !== null) return 'NOT_CHOSEN';
    return figures.listed < figures.all.items ? 'NOT_LISTED' : 'NOT_SOLD';
}

/** Why a group is missing from a run's groups. */
export function groupAbsentBecause(figures: MarginFigures, parameters: MarginParameters): AbsentBecause {
    if (parameters.groups !== null) return 'NOT_CHOSEN';
    return figures.otherGroups === null ? 'NOT_SOLD' : 'NOT_LISTED';
}

const figureOf = (figure: MarginFigure): ComparedFigure => ({
    revenue: figure.revenue,
    cost: figure.cost,
    margin: figure.margin,
    lines: figure.lines,
    revenueLines: figure.revenueLines,
    costedLines: figure.costedLines,
    purchaseCostedLines: figure.purchaseCostedLines,
    quantity: figure.quantity,
});

/** One row of both years, or of one. */
export function compareRow<Key>(key: Key, later: MarginFigure | null, earlier: MarginFigure | null, why: { later: AbsentBecause; earlier: AbsentBecause }, sharpPoints: string, rate: CompareRate): ComparedRow<Key> {
    const both = later !== null && earlier !== null ? isMoved(earlier, later, sharpPoints) : { moved: false, movePoints: null };
    return {
        key,
        later: later && figureOf(later),
        earlier: earlier && figureOf(convertFigure(earlier, rate)),
        absent: later === null ? { from: 'LATER', because: why.later } : earlier === null ? { from: 'EARLIER', because: why.earlier } : null,
        ...both,
    };
}

export interface CompareSide {
    figures: MarginFigures;
    parameters: MarginParameters;
}

/**
 * The product groups of both years, the later year's order first, then the groups of the
 * earlier year only. Only the groups each run shows by name are compared; the rest of either is
 * added up beside them as its other groups.
 */
export function compareGroups(later: CompareSide, earlier: CompareSide, sharpPoints: string, rate: CompareRate): Array<ComparedRow<string | null>> {
    const why = { later: groupAbsentBecause(later.figures, later.parameters), earlier: groupAbsentBecause(earlier.figures, earlier.parameters) };
    const before = new Map(earlier.figures.groups.map((one) => [one.group, one.all]));
    const rows = later.figures.groups.map(({ group, all }) => compareRow(group, all, before.get(group) ?? null, why, sharpPoints, rate));
    const seen = new Set(later.figures.groups.map(({ group }) => group));
    return [...rows, ...earlier.figures.groups.filter(({ group }) => !seen.has(group)).map(({ group, all }) => compareRow(group, null, all, why, sharpPoints, rate))];
}
