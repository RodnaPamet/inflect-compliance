/**
 * Whether a bank account and the ledger agree (Inflect Business P20.3), pure.
 *
 * The bank's closing balance and the ledger's balance differ for reasons that
 * can be NAMED: the two did not start equal; the bank shows money the books
 * have not taken in (unmatched, or posted on a later day); the books hold an
 * entry the bank does not show. Whatever is left after those is UNEXPLAINED,
 * and nothing here ever folds it into another figure.
 *
 *   bank closing - ledger balance
 *     = starting difference + unmatched - only in the books + unexplained
 *
 * Zero is never complete: an account with no statement is `NO_STATEMENT`,
 * never reconciled.
 *
 * @module lib/erp/bank-reconcile
 */

export const BANK_RECONCILE_STATES = ['RECONCILED', 'RECONCILED_WITH_ITEMS', 'NOT_RECONCILED', 'NO_STATEMENT'] as const;
export type BankReconcileState = (typeof BANK_RECONCILE_STATES)[number];

export interface ReconcileFacts {
    /** The statement's closing balance, or null when the account has none. */
    readonly bankClosingMinor: number | null;
    /** The opening balance of the account's earliest statement. */
    readonly firstOpeningMinor: number;
    /** Every transaction on the account up to the day, once each. */
    readonly movementsMinor: number;
    /** What the matches in the books on that day took of them. */
    readonly inBooksMinor: number;
    /** The ledger's balance on the day, in the account's currency. */
    readonly ledgerMinor: number;
    /** The part of it that was there before the first statement: the opening. */
    readonly ledgerOpeningMinor: number;
    /** Lines no transaction could be told for: a person has yet to decide them. */
    readonly linesInReview: number;
    /** Ledger lines on the account in another currency: no figure here holds them. */
    readonly otherCurrencyLines: number;
}

export interface Reconciliation {
    readonly state: BankReconcileState;
    readonly differenceMinor: number;
    /** The bank's first opening balance less the ledger's. */
    readonly startingDifferenceMinor: number;
    /** On the bank's side, not in the books by the day. */
    readonly unmatchedMinor: number;
    /** In the books by the day, from no bank transaction and after the opening. */
    readonly onlyInBooksMinor: number;
    readonly unexplainedMinor: number;
}

export function reconcile(f: ReconcileFacts): Reconciliation {
    const onlyInBooksMinor = f.ledgerMinor - f.ledgerOpeningMinor - f.inBooksMinor;
    if (f.bankClosingMinor === null) {
        return { state: 'NO_STATEMENT', differenceMinor: 0, startingDifferenceMinor: 0, unmatchedMinor: 0, onlyInBooksMinor, unexplainedMinor: 0 };
    }
    const differenceMinor = f.bankClosingMinor - f.ledgerMinor;
    const startingDifferenceMinor = f.firstOpeningMinor - f.ledgerOpeningMinor;
    const unmatchedMinor = f.movementsMinor - f.inBooksMinor;
    const unexplainedMinor = f.bankClosingMinor - f.firstOpeningMinor - f.movementsMinor;
    const clean = startingDifferenceMinor === 0 && unexplainedMinor === 0 && f.linesInReview === 0 && f.otherCurrencyLines === 0;
    const state: BankReconcileState = !clean ? 'NOT_RECONCILED' : unmatchedMinor === 0 && onlyInBooksMinor === 0 && differenceMinor === 0 ? 'RECONCILED' : 'RECONCILED_WITH_ITEMS';
    return { state, differenceMinor, startingDifferenceMinor, unmatchedMinor, onlyInBooksMinor, unexplainedMinor };
}
