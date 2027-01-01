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
import { RESULTS_LISTED_MAX } from './runs';

export const MARGIN_FORMULA_VERSION = 1;

export const MARGIN_PERIODS = ['MONTH', 'QUARTER', 'YEAR'] as const;
export type MarginPeriod = (typeof MARGIN_PERIODS)[number];

/** 8a lists products; 8b adds its exceptions as outcomes of their own. */
export const MARGIN_OUTCOMES = ['LISTED'] as const;
export type MarginOutcome = (typeof MARGIN_OUTCOMES)[number];

/** The products with the largest revenue, each with every period (owner decision of 1 January 2027). */
export const MARGIN_LISTED_MAX = RESULTS_LISTED_MAX;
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

export interface MarginFigures {
    /** `items`: the products sold; `groups`: the product groups, the lines without one counted as one. */
    all: MarginFigure & { items: number; groups: number };
    periods: MarginPeriodFigure[];
    /** The groups with the largest revenue, each over the periods; `group` null for the lines that name none. */
    groups: Array<{ group: string | null; all: MarginFigure; periods: MarginCell[] }>;
    /** Groups beyond `MARGIN_GROUPS_SHOWN`, added up. Null when every group is shown. */
    otherGroups: null | { groups: number; all: MarginFigure };
    listed: number;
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
