/**
 * WHAT GOODS ARE CARRIED AT AGAINST WHAT THEY CAN BE SOLD FOR (Infleqt Audit 7c): what
 * the auditor chooses, what a run says, and the numbers of it. The calculation itself
 * is one statement (`repositories/AuditInventoryValuationSql.ts`); a plain second
 * one in the tests holds it to these rules:
 *
 *   - `realisable = round6(P × quantity × rate × (100 − discount) × (100 − selling −
 *     completion) ÷ (Pq × (100 + VAT) × 100))`: a price is a fraction, P for Pq pieces,
 *     and each amount is one expression rounded once, half away from zero.
 *   - What is carried is the client's amount, never quantity by unit cost.
 *   - Items are never set off against each other.
 *   - What was not tested is said, with its value and why. It is never "no problem".
 *
 * For goods and finished products. What materials for production are worth is not
 * judged by their own selling price.
 *
 * Amounts are decimal text in the currency of the stock list. Pure.
 */
import { fromMillionths, toMillionths } from '../audit-datasets/kinds';

/** Another number when a formula changes; a run keeps its own. */
export const VALUATION_FORMULA_VERSION = 1;

/** The lev and the euro at the fixed rate, and no other two currencies (owner decision 199). */
export const LEV_FOR_ONE_EURO = '1.95583';

export const VALUATION_OUTCOMES = ['ABOVE_SELLING_PRICE', 'ABOVE_LAST_PURCHASE', 'DOES_NOT_MULTIPLY', 'NOT_TESTED'] as const;
export type ValuationOutcome = (typeof VALUATION_OUTCOMES)[number];
/** Those with a difference, which can be decided about. */
export const VALUATION_FOUND = ['ABOVE_SELLING_PRICE', 'ABOVE_LAST_PURCHASE', 'DOES_NOT_MULTIPLY'] as const satisfies readonly ValuationOutcome[];
export type FoundOutcome = (typeof VALUATION_FOUND)[number];

/** Of the item itself, so neither side can be tested. */
export const ITEM_WHY_NOT = ['ITEM_HAS_SEVERAL_UNITS', 'COST_INCOMPLETE', 'QUANTITY_NOT_POSITIVE'] as const;
export const SELLING_WHY_NOT = [
    ...ITEM_WHY_NOT,
    'NOT_IN_PRICES',
    /** It is in the price list, but its first price is from a day after the stock list's. */
    'FIRST_PRICE_IS_LATER',
    'NOT_SOLD_IN_THESE_DAYS',
    'UNITS_DIFFER',
    'PRICE_INCOMPLETE',
    /** Two prices from one day. */
    'SEVERAL_PRICES',
    'PRICE_NOT_POSITIVE',
    'SOLD_TOO_FEW',
] as const;
export type SellingWhyNot = (typeof SELLING_WHY_NOT)[number];
export const PURCHASE_WHY_NOT = [...ITEM_WHY_NOT, 'NOT_IN_PURCHASES', 'UNITS_DIFFER', 'COST_IS_ZERO'] as const;
export type PurchaseWhyNot = (typeof PURCHASE_WHY_NOT)[number];

export const VALUATION_SIGNS = ['LOWER_PRICE_LATER', 'FEW_SOLD', 'RETURNS_LEFT_OUT', 'FREE_GOODS', 'UNIT_NOT_NAMED', 'DAMAGED_AT_COUNT'] as const;
/** `DAMAGED_AT_COUNT` is read from the test counts each time, and is not stored with the run. */
export type ValuationSign = (typeof VALUATION_SIGNS)[number];

export const VALUATION_WARNINGS = [
    /** The price or the cost is in the other one of lev and euro. */
    'LEV_AND_EURO_COMPARED',
    /** The rows of the stock list were removed, so its own arithmetic was not tested. */
    'LIST_ROWS_REMOVED',
    /** The auditor said the purchase costs are without VAT, and the header of the column says with it. */
    'COST_HEADER_SAYS_VAT',
] as const;
export type ValuationWarning = (typeof VALUATION_WARNINGS)[number];

export const GROUPS_CHOSEN_MAX = 50;
export const LATER_DAYS_MAX = 366;

// ─── What the auditor chooses ───

interface OffThePrice {
    /** Percent of the price, typed; together below 100. */
    sellingCost: string;
    completionCost: string;
    /** Of prices that include VAT, percent; null: they do not. */
    vatRate: string | null;
}
export type SellingChoice = OffThePrice &
    (
        | {
              from: 'PRICE_LIST';
              datasetId: string;
              /** The usual discount, percent. */
              discount: string;
              /** Lower prices up to so many days after the list's day. Looked for either way; `used`: they are what is compared with. */
              later: { days: number; used: boolean };
          }
        | {
              from: 'SALES';
              datasetId: string;
              /** The days whose sales give the price, both included. */
              firstDay: string;
              lastDay: string;
              /** An item of which less than this percent of its quantity was sold is not tested by that. */
              smallestShare: string;
          }
    );

/** What a valuation is made with, as it is kept on the run. Percentages and amounts are decimal text. */
export interface ValuationParameters {
    /** Null: every product group. In it, null is what has none. */
    groups: Array<string | null> | null;
    /** Null: not compared with what the goods can be sold for. */
    selling: SellingChoice | null;
    /** The last purchase cost. `vatRate` null: the costs do not include it. */
    purchases: null | { datasetId: string; vatRate: string | null };
    /** Listed is what is above both: an amount, and a percent of what the item is carried at. */
    smallest: { amount: string; percent: string };
}

/** What a form proposes. The costs of selling, the discount and the VAT rate are never proposed: 0 is a statement. */
export const PROPOSED = { smallestAmount: '1', smallestPercent: '0', smallestShare: '1', laterDays: 90, laterUsed: true, daysBack: 90 } as const;

const shiftDay = (day: string, days: number) => {
    const at = new Date(`${day}T00:00:00Z`);
    at.setUTCDate(at.getUTCDate() + days);
    return at.toISOString().slice(0, 10);
};

/** The days whose sales give the price: those after the list's day when the sales go on past it, else the last 90 days there are. */
export function proposedDays(listDay: string, sales: { periodStart: string | null; periodEnd: string }): { firstDay: string; lastDay: string } {
    const first = sales.periodEnd > listDay ? shiftDay(listDay, 1) : shiftDay(sales.periodEnd, 1 - PROPOSED.daysBack);
    return { firstDay: sales.periodStart !== null && sales.periodStart > first ? sales.periodStart : first, lastDay: sales.periodEnd };
}

/** How many of the list's currency one unit of the other is, as a factor above and one below the line. Null: they are not compared. */
export function rateBetween(from: string, to: string): { up: string; down: string } | null {
    if (from === to) return { up: '1', down: '1' };
    if (from === 'EUR' && to === 'BGN') return { up: LEV_FOR_ONE_EURO, down: '1' };
    if (from === 'BGN' && to === 'EUR') return { up: '1', down: LEV_FOR_ONE_EURO };
    return null;
}

// ─── What a run says ───

/** Items, and what they are carried at. */
export interface ItemsAt {
    items: number;
    value: string;
}
export interface NotTested<Why extends string> extends ItemsAt {
    why: Why;
}
/** Items, and the difference found on them. */
export interface Found {
    items: number;
    amount: string;
}

/** Exact, over every item of the groups chosen. */
export interface ValuationFigures {
    /** All of them, and what they are carried at. */
    all: ItemsAt;
    /** Quantity 0 at value 0: there is nothing to test. In no other figure. */
    nothingInStock: number;
    selling: null | {
        /** How many of the list's items are in the other file at all. */
        found: number;
        /** Compared although one of the two names no unit. */
        unitNotNamed: number;
        tested: ItemsAt;
        /** From sales: what the quantity really sold in those days is carried at, of what was tested. */
        soldValue: string | null;
        /** Carried above what it can be sold for. */
        above: Found;
        /** So too, but under the smallest difference that counts. */
        small: Found;
        notTested: Array<NotTested<SellingWhyNot>>;
        signs: Record<'LOWER_PRICE_LATER' | 'FEW_SOLD' | 'RETURNS_LEFT_OUT', number>;
    };
    purchases: null | {
        found: number;
        unitNotNamed: number;
        tested: ItemsAt;
        above: Found;
        /** Equal within the rounding of a unit cost, or under the smallest difference that counts. */
        small: Found;
        notTested: Array<NotTested<PurchaseWhyNot>>;
        signs: Record<'FREE_GOODS', number>;
        /** Decimals the cost column shows, at least 2. */
        decimals: number;
    };
    /** The list's own arithmetic, over its lines with a quantity, a unit cost and an amount. Null: there are none to test. */
    arithmetic: null | {
        lines: number;
        /** The amount is more than quantity by cost, or less. Without a sign. */
        tooHigh: Found;
        tooLow: Found;
        small: Found;
        decimals: number;
    };
    /** How many rows of each outcome are kept. Fewer than were found: only the largest are listed. */
    listed: Record<ValuationOutcome, number>;
}

const HUNDRED = BigInt(100);
const ZERO = BigInt(0);

/** The number of items not tested, and what they are carried at: against a selling price when there was one to compare. */
export function notTestedOf({ selling, purchases }: ValuationFigures): { items: number; value: string } {
    const reasons = (selling ?? purchases)?.notTested ?? [];
    return { items: reasons.reduce((sum, { items }) => sum + items, 0), value: fromMillionths(reasons.reduce((sum, { value }) => sum + toMillionths(value), ZERO)) };
}

/** Of one outcome, over every item: how many, and by how much. Without a sign. */
export function foundOf(figures: ValuationFigures, outcome: FoundOutcome): { items: number; amount: string } {
    if (outcome === 'ABOVE_SELLING_PRICE') return figures.selling?.above ?? { items: 0, amount: '0' };
    if (outcome === 'ABOVE_LAST_PURCHASE') return figures.purchases?.above ?? { items: 0, amount: '0' };
    if (figures.arithmetic === null) return { items: 0, amount: '0' };
    const { tooHigh, tooLow } = figures.arithmetic;
    return { items: tooHigh.items + tooLow.items, amount: fromMillionths(toMillionths(tooHigh.amount) + toMillionths(tooLow.amount)) };
}

/** A part of a whole as a whole percent, half away from zero; null when there is no whole. Never 100 for less than all, nor 0 for more than nothing. */
export function percentOf(part: string, whole: string): number | null {
    const [p, w] = [toMillionths(part), toMillionths(whole)];
    if (w <= ZERO) return null;
    const rounded = Number((p * HUNDRED * BigInt(2) + w) / (w * BigInt(2)));
    if (rounded >= 100 && p < w) return 99;
    return rounded <= 0 && p > ZERO ? 1 : rounded;
}

/** An amount for one piece, to be shown and never worked with. */
export function eachOf(amount: string | null, quantity: string | null): string | null {
    if (amount === null || quantity === null) return null;
    const [a, q] = [toMillionths(amount), toMillionths(quantity)];
    if (q <= ZERO) return null;
    const size = ((a < ZERO ? -a : a) * BigInt(2_000_000) + q) / (q * BigInt(2));
    return fromMillionths(a < ZERO ? -size : size);
}
