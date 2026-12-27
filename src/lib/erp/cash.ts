/**
 * Cash in a drawer, as pure rules (Inflect Business P21): the closed lists a
 * voucher and a count use, and the arithmetic of a count. No database, no
 * clock, no Node built-in, so a screen may read it.
 *
 * @module lib/erp/cash
 */
import { ERP_MAX_MINOR, parseAmountMinor } from './ledger';

export const ERP_CASH_BOX_STATUSES = ['ACTIVE', 'CLOSED'] as const;
export const ERP_CASH_VOUCHER_KINDS = ['RECEIPT', 'PAYMENT'] as const;
export type ErpCashVoucherKind = (typeof ERP_CASH_VOUCHER_KINDS)[number];
export const ERP_CASH_VOUCHER_STATUSES = ['PROPOSED', 'APPROVED', 'REJECTED'] as const;
export type ErpCashVoucherStatus = (typeof ERP_CASH_VOUCHER_STATUSES)[number];
export const ERP_CASH_VOUCHER_REJECT_CODES = ['WRONG_AMOUNT', 'WRONG_ACCOUNT', 'WRONG_DAY', 'NEEDS_EVIDENCE', 'NOT_CASH', 'OTHER'] as const;
export type ErpCashVoucherRejectCode = (typeof ERP_CASH_VOUCHER_REJECT_CODES)[number];

export const ERP_CASH_COUNT_STATUSES = ['COUNTED', 'ACCEPTED', 'RECOUNT'] as const;
export type ErpCashCountStatus = (typeof ERP_CASH_COUNT_STATUSES)[number];
/** Why a drawer held another amount than the books. */
export const ERP_CASH_VARIANCE_CODES = ['UNEXPLAINED', 'WRONG_CHANGE', 'FALSE_OR_DAMAGED_MONEY', 'SUSPECTED_THEFT', 'OTHER'] as const;
export type ErpCashVarianceCode = (typeof ERP_CASH_VARIANCE_CODES)[number];

/** The euro notes and coins, in cents. */
export const ERP_EURO_DENOMINATIONS: readonly number[] = [50000, 20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50, 20, 10, 5, 2, 1];
/** The most kinds of note and coin one count names. */
export const ERP_CASH_DENOMINATIONS_MAX = 30;
/** The most pieces of one kind. */
export const ERP_CASH_PIECES_MAX = 1_000_000;

export interface CashDenomination {
    readonly valueMinor: number;
    readonly pieces: number;
}

export type DenominationsRefusal = 'EMPTY' | 'TOO_MANY' | 'VALUE' | 'NOT_A_EURO_VALUE' | 'REPEATED' | 'PIECES' | 'TOO_LARGE';

/**
 * What the counted notes and coins add up to, largest first. An empty drawer
 * is stated with zero pieces, never with an empty list. The money is added
 * here and never taken from the caller.
 */
export function countDenominations(
    input: readonly { readonly value: string; readonly pieces: number }[],
    currency: string,
): { rows: CashDenomination[]; totalMinor: number } | { refusal: DenominationsRefusal; index: number } {
    if (!Array.isArray(input) || input.length === 0) return { refusal: 'EMPTY', index: 0 };
    if (input.length > ERP_CASH_DENOMINATIONS_MAX) return { refusal: 'TOO_MANY', index: ERP_CASH_DENOMINATIONS_MAX };
    const seen = new Set<number>();
    const rows: CashDenomination[] = [];
    let totalMinor = 0;
    for (const [index, row] of input.entries()) {
        const valueMinor = parseAmountMinor(row?.value);
        if (valueMinor === null) return { refusal: 'VALUE', index };
        if (currency === 'EUR' && !ERP_EURO_DENOMINATIONS.includes(valueMinor)) return { refusal: 'NOT_A_EURO_VALUE', index };
        if (seen.has(valueMinor)) return { refusal: 'REPEATED', index };
        seen.add(valueMinor);
        if (!Number.isInteger(row.pieces) || row.pieces < 0 || row.pieces > ERP_CASH_PIECES_MAX) return { refusal: 'PIECES', index };
        totalMinor += valueMinor * row.pieces;
        if (totalMinor > ERP_MAX_MINOR) return { refusal: 'TOO_LARGE', index };
        rows.push({ valueMinor, pieces: row.pieces });
    }
    return { rows: rows.sort((a, b) => b.valueMinor - a.valueMinor), totalMinor };
}
