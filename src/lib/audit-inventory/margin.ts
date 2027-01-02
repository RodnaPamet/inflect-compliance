/**
 * Margin per product and period (Infleqt Audit 8a): what a margin run is asked, the periods it
 * works in, and what it finds, as the page and the statement both read them. Pure.
 *
 * Revenue and cost are a sales line's own (`DATASET_KIND_SPECS.SALES_LINES.value` and
 * `.costValue`), without VAT. A line without a cost takes the average unit cost of the same
 * item's purchases in the same period, when the auditor chose a purchase-costs file (owner
 * decision of 1 January 2027). A margin is worked out only when every line of the item in the
 * period has a revenue and a cost: otherwise it is null with the reason, never a zero.
 */
import { fromMillionths, toMillionths } from '@/lib/audit-datasets/kinds';

/** 2: the exceptions (8b). A run of 1 found none, and says it was made by rules since changed. */
export const MARGIN_FORMULA_VERSION = 2;

export const MARGIN_PERIODS = ['MONTH', 'QUARTER', 'YEAR'] as const;
export type MarginPeriod = (typeof MARGIN_PERIODS)[number];

/**
 * What a margin finds (8b, owner decisions of 1 January 2027), each of a product over the whole
 * run unless it says otherwise, and each with its own 10,000 rows, the largest shortfall first:
 *
 *   - `NEGATIVE`: it cost more than it sold for.
 *   - `BELOW_COST`: some of its lines (sales, not returns) sold for less than their own cost,
 *     whatever the whole says.
 *   - `THIN`: a margin of nothing or more, but less than the run's share of revenue.
 *   - `SHARP_MOVE`: between two periods one after the other, its margin rate moved by the
 *     run's points or more; the largest move of the product.
 *
 * A product whose margin is not whole is none of the first three but `BELOW_COST`: a line's own
 * figures say that much.
 */
export const MARGIN_FOUND = ['NEGATIVE', 'BELOW_COST', 'THIN', 'SHARP_MOVE'] as const;
export type MarginFound = (typeof MARGIN_FOUND)[number];
export const MARGIN_OUTCOMES = ['LISTED', ...MARGIN_FOUND] as const;
export type MarginOutcome = (typeof MARGIN_OUTCOMES)[number];

/** What a margin exception is decided as. `ERROR`: it is a misstatement, and the whole shortfall is. */
export const MARGIN_DECISION_CODES = ['ERROR', 'PROMOTION_OR_DISCOUNT', 'CLEARANCE', 'COST_TIMING', 'COST_ALLOCATION', 'OTHER'] as const;
export type MarginDecisionCode = (typeof MARGIN_DECISION_CODES)[number];

/** The defaults the form offers (owner decision of 1 January 2027), and the bounds of what it takes. */
export const MARGIN_THIN_DEFAULT = '5';
export const MARGIN_SHARP_DEFAULT = '10';
export const MARGIN_THIN_MAX = 100;
export const MARGIN_SHARP_MAX = 1000;

/** The products with the largest revenue, each with every period (owner decision of 1 January 2027). */
/** `RESULTS_LISTED_MAX` of `runs.ts`, which reads this module's decision codes; a unit test holds the two equal. */
export const MARGIN_LISTED_MAX = 10_000;
/** The product groups shown by name; the rest are added up as the other groups. */
export const MARGIN_GROUPS_SHOWN = 200;
/** No period of a run is longer than a year, and a run covers at most this many. */
export const MARGIN_PERIODS_MAX = 60;

export const COST_SOURCES = ['LINE', 'PURCHASE_AVERAGE'] as const;
export type CostSource = (typeof COST_SOURCES)[number];

/** Why a margin is not given. */
export const MARGIN_WHY_NOT = ['REVENUE_INCOMPLETE', 'COST_INCOMPLETE', 'NO_REVENUE'] as const;
export type MarginWhyNot = (typeof MARGIN_WHY_NOT)[number];

/**
 * Said of a run from its data before it: purchase costs turned from levs into euros or back
 * at the fixed rate, and a purchase-costs file whose header says VAT taken without a rate.
 */
export const MARGIN_WARNINGS = ['LEV_AND_EURO_COMPARED', 'COST_HEADER_SAYS_VAT'] as const;
export type MarginWarning = (typeof MARGIN_WARNINGS)[number];

export interface MarginParameters {
    period: MarginPeriod;
    /** Null: every group. `null` in the list: the lines that name none. */
    groups: Array<string | null> | null;
    /** The sales' VAT rate in percent, given exactly when their amounts include it. */
    vatRate: string | null;
    /** A purchase-costs file for the lines without a cost, with its VAT rate when its amounts include it. */
    purchases: null | { datasetId: string; vatRate: string | null };
    /**
     * Percent of revenue under which a margin is thin, and percentage points a margin rate moves by
     * to be a sharp move. Absent on a run of the first rules, which found no exceptions.
     */
    thresholds?: { thinPercent: string; sharpPoints: string };
}

/** The figures of some lines: of a period, a group in a period, or the whole run. Amounts in the sales' currency. */
export interface MarginFigure {
    lines: number;
    /** Lines with a revenue, and with a cost, and of these how many took it from purchases. */
    revenueLines: number;
    costedLines: number;
    purchaseCostedLines: number;
    quantity: string;
    revenue: string;
    /** Of the lines that have one. Whole only when `costedLines === lines`. */
    cost: string;
    /** Null unless every line has a revenue and a cost. */
    margin: string | null;
}

/** What a listed product, or a group, sold in one period: `periods` of a result row. */
export interface MarginCell extends MarginFigure {
    startOn: string;
}

export interface MarginPeriodFigure extends MarginFigure {
    /** `YYYY-MM-DD`: the period's first and last day, and whether the sales cover only a part of it. */
    startOn: string;
    endOn: string;
    partial: boolean;
}

/** What the statement read of the sales file, before VAT and purchases: `figures.filed` (8H). */
export interface MarginFiled {
    lines: number;
    valueLines: number;
    value: string;
    ownCostLines: number;
    ownCost: string;
}

export interface MarginFigures {
    /** `items`: the products sold; `groups`: the product groups, the lines without one counted as one. */
    all: MarginFigure & { items: number; groups: number };
    periods: MarginPeriodFigure[];
    /**
     * The groups with the largest revenue, each over the periods; `group` null for the lines that name none.
     * `items`: the products with a line in it (8c); absent on a run made before.
     */
    groups: Array<{ group: string | null; items?: number; all: MarginFigure; periods: MarginCell[] }>;
    /** Groups beyond `MARGIN_GROUPS_SHOWN`, added up. Null when every group is shown. */
    otherGroups: null | { groups: number; all: MarginFigure };
    listed: number;
    /** Of each exception, how many products it found and how many are kept. Absent on a run of the first rules. */
    found?: Record<MarginFound, { items: number; kept: number; shortfall: string }>;
    /** What the statement read of the file as it is, for the page to reconcile to the import's totals. Absent on a run made before 8H. */
    filed?: MarginFiled;
}

const ZERO = BigInt(0);

/** Whether every line of a figure has what a margin needs. */
export function whyNoMargin(figure: Pick<MarginFigure, 'lines' | 'revenueLines' | 'costedLines' | 'revenue'>): MarginWhyNot | null {
    if (figure.revenueLines !== figure.lines) return 'REVENUE_INCOMPLETE';
    if (figure.costedLines !== figure.lines) return 'COST_INCOMPLETE';
    return null;
}

/**
 * Margin as a part of revenue, in percent to one decimal, half away from zero. Null without
 * a margin, and `NO_REVENUE` when revenue is nothing or below: a margin on no sales is no rate.
 */
export function marginPercent(figure: Pick<MarginFigure, 'lines' | 'revenueLines' | 'costedLines' | 'revenue' | 'margin'>): { percent: string | null; why: MarginWhyNot | null } {
    const why = whyNoMargin(figure);
    if (why !== null || figure.margin === null) return { percent: null, why: why ?? 'COST_INCOMPLETE' };
    const revenue = toMillionths(figure.revenue);
    if (revenue <= ZERO) return { percent: null, why: 'NO_REVENUE' };
    const margin = toMillionths(figure.margin);
    // Tenths of a percent: margin × 1000 / revenue, half away from zero.
    const scaled = margin * BigInt(1000);
    const tenths = (scaled * BigInt(2) + (scaled < ZERO ? -revenue : revenue)) / (BigInt(2) * revenue);
    const sign = tenths < ZERO ? '-' : '';
    const whole = tenths < ZERO ? -tenths : tenths;
    return { percent: `${sign}${whole / BigInt(10)}.${whole % BigInt(10)}`, why: null };
}

/** Revenue without VAT at `rate` percent, in whole millionths half away from zero. */
export function withoutVat(amount: string, rate: string | null): string {
    if (rate === null) return amount;
    const value = toMillionths(amount);
    const hundred = BigInt(100) * BigInt(1_000_000);
    const by = hundred + toMillionths(rate);
    const scaled = value * hundred;
    return fromMillionths((scaled * BigInt(2) + (scaled < ZERO ? -by : by)) / (BigInt(2) * by));
}

const pad = (n: number) => String(n).padStart(2, '0');
const dayOf = (year: number, month: number, day: number) => `${year}-${pad(month)}-${pad(day)}`;
const lastDayOf = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** The first day of the period that holds `day`, as `date_trunc` gives it. */
export function periodStartOf(day: string, period: MarginPeriod): string {
    const [year, month] = [Number(day.slice(0, 4)), Number(day.slice(5, 7))];
    if (period === 'YEAR') return dayOf(year, 1, 1);
    if (period === 'QUARTER') return dayOf(year, month - ((month - 1) % 3), 1);
    return dayOf(year, month, 1);
}

/** The last day of the period that starts on `start`. */
export function periodEndOf(start: string, period: MarginPeriod): string {
    const [year, month] = [Number(start.slice(0, 4)), Number(start.slice(5, 7))];
    const last = period === 'YEAR' ? 12 : period === 'QUARTER' ? month + 2 : month;
    return dayOf(year, last, lastDayOf(year, last));
}

/** Every period from the one that holds `from` to the one that holds `to`, each said to be partial when the days cover only a part of it. */
export function periodsBetween(from: string, to: string, period: MarginPeriod): Array<{ startOn: string; endOn: string; partial: boolean }> {
    const periods: Array<{ startOn: string; endOn: string; partial: boolean }> = [];
    let start = periodStartOf(from, period);
    while (start <= to) {
        const end = periodEndOf(start, period);
        periods.push({ startOn: start, endOn: end, partial: start < from || end > to });
        const next = new Date(`${end}T00:00:00Z`);
        next.setUTCDate(next.getUTCDate() + 1);
        start = next.toISOString().slice(0, 10);
    }
    return periods;
}

const HUNDRED = BigInt(100);
const MILLION = BigInt(1_000_000);
const abs = (n: bigint) => (n < ZERO ? -n : n);
/** `n ÷ d` in whole millionths, half away from zero; `d` above zero. As the statement's `divided`. */
const dividedMillionths = (n: bigint, d: bigint) => (BigInt(2) * MILLION * n + (n < ZERO ? -d : n > ZERO ? d : ZERO)) / (BigInt(2) * d);

/**
 * How far a whole margin falls short of `thinPercent` of revenue, or null when it does not:
 * thin ones only, not a loss, and never on no revenue. Millionths in, millionths out.
 */
export function thinShortfall(revenue: string, margin: string, thinPercent: string): string | null {
    const [r, m, t] = [toMillionths(revenue), toMillionths(margin), toMillionths(thinPercent)];
    if (r <= ZERO || m < ZERO) return null;
    // m < t% × r, in millionths: m × 100 × 10⁶ < t × r.
    const gap = t * r - m * HUNDRED * MILLION;
    if (gap <= ZERO) return null;
    return fromMillionths(dividedMillionths(gap, HUNDRED * MILLION * MILLION));
}

/**
 * A move of a margin rate between two periods, each with a whole margin on revenue above nothing:
 * whether it is `sharpPoints` or more, and the margin it made in the later period less what the
 * earlier rate would have made of the same revenue. Null when either period has no rate.
 */
export function marginMove(before: { revenue: string; margin: string | null }, after: { revenue: string; margin: string | null }, sharpPoints: string): { sharp: boolean; shortfall: string } | null {
    if (before.margin === null || after.margin === null) return null;
    const [r1, m1, r2, m2] = [toMillionths(before.revenue), toMillionths(before.margin), toMillionths(after.revenue), toMillionths(after.margin)];
    if (r1 <= ZERO || r2 <= ZERO) return null;
    const points = toMillionths(sharpPoints);
    // |m2/r2 − m1/r1| × 100 ≥ points, without dividing: |m2·r1 − m1·r2| × 100 × 10⁶ ≥ points × r1 × r2.
    const sharp = abs(m2 * r1 - m1 * r2) * HUNDRED * MILLION >= points * r1 * r2;
    return { sharp, shortfall: fromMillionths(m2 - dividedMillionths(m1 * r2, r1 * MILLION)) };
}
