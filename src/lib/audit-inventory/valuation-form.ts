/**
 * What a person types into the form of a valuation (Infleqt Audit 7c), read as the
 * server reads it, and beside which answer a refusal belongs. Pure.
 */
import { parseDecimal } from '../tabular/values';

/** Percent, 0 to 99.99: `5`, `7,5`, `20 %`. Null: it is none. */
export function readPercent(typed: string): string | null {
    const read = parseDecimal(typed.trim().replace(/%$/, ''), { maxDecimals: 2 });
    return read.ok && /^\d{1,2}(?:\.\d{1,2})?$/.test(read.value) ? read.value : null;
}

/** The smallest difference that counts: an amount of zero or more. `1.555` could be two numbers, so it is none. */
export function readSmallest(typed: string): string | null {
    const read = parseDecimal(typed.trim(), { maxDecimals: 2 });
    return read.ok && /^\d{1,15}(?:\.\d{1,2})?$/.test(read.value) ? read.value : null;
}

/** A whole number from 1 to the most. */
export function readDays(typed: string, most: number): number | null {
    const days = /^\d{1,4}$/.test(typed.trim()) ? Number(typed.trim()) : 0;
    return days >= 1 && days <= most ? days : null;
}

/** The answers of the form, in the order they stand on it. */
export const ANSWERS = [
    'list', 'groups', 'from', 'sellingData', 'sellingVat', 'discount', 'laterDays', 'days', 'smallestShare', 'sellingCost', 'completionCost', 'purchaseData', 'includesVat', 'purchaseVat', 'smallestAmount', 'smallestPercent',
] as const;
export type Answer = (typeof ANSWERS)[number];

/** What a server's refusal is about. Empty: nothing on the form would change it. */
export function answersOf({ reason, side, sides }: { reason: string; side?: unknown; sides?: unknown }): Answer[] {
    const dataOf = (one: unknown): Answer[] => (one === 'LIST' ? ['list'] : one === 'SELLING' ? ['sellingData'] : one === 'PURCHASES' ? ['purchaseData'] : []);
    switch (reason) {
        case 'NO_ITEM_IN_COMMON':
            return Array.isArray(sides) ? sides.flatMap(dataOf) : [];
        case 'VAT_RATE_NEEDED':
        case 'VAT_RATE_NOT_NEEDED':
            return [side === 'PURCHASES' ? 'purchaseVat' : 'sellingVat'];
        case 'COSTS_TAKE_THE_WHOLE_PRICE':
            return ['sellingCost'];
        case 'DAYS_NOT_IN_ORDER':
        case 'SALES_DAYS_NOT_COVERED':
            return ['days'];
        case 'NO_PRICE_TO_COMPARE':
            return ['from'];
        case 'GROUP_NOT_IN_LIST':
            return ['groups'];
        default:
            return dataOf(side);
    }
}
