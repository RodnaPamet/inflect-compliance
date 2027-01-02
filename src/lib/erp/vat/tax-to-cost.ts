/**
 * How much of a posted bill's VAT belongs to the cost of what was bought
 * (docs/reasoning/ROADMAP.md, F4). Pure.
 *
 * Tax that may not be deducted is part of the purchase price (СС 16 т. 4 and
 * СС 2 т. 5.1: "невъзстановимите данъци"; ЗСч чл. 24 ал. 2 points there). A
 * bill is posted with its whole tax on a VAT account before anybody decides
 * how much a return may take of it, so the rest has to be moved afterwards.
 */

export interface BillTaxOnAccount {
    /** What the bill still has on its VAT account, in cents, a debit positive. */
    readonly standsMinor: bigint;
    /** What its return takes as credit. Null while the year's share is not recorded. */
    readonly creditMinor: bigint | null;
    /** The whole tax the return tells of. Null is not known. */
    readonly taxMinor: bigint | null;
}

const ZERO = BigInt(0);

/** What stands on the VAT account and no return takes: nothing, an amount, or null while it is not known. */
export function taxLeftForCost({ standsMinor, creditMinor, taxMinor }: BillTaxOnAccount): bigint | null {
    if (standsMinor <= ZERO || taxMinor === null) return ZERO;
    if (creditMinor === null) return null;
    // At another rate the ledger may have taken less, or more, than the tax the return tells of.
    const left = (taxMinor < standsMinor ? taxMinor : standsMinor) - creditMinor;
    return left > ZERO ? left : ZERO;
}

/** What one bill's tax says to the month it was posted in. */
export type TaxToCostStanding =
    /** Nothing to do: all of it is claimed, or the rest is in the cost. */
    | { readonly state: 'SETTLED' }
    /** No month claims this much. Null is not known yet. */
    | { readonly state: 'LEFT'; readonly leftMinor: bigint | null }
    /** It was moved, and the bill was decided otherwise since, so the entry no longer fits. */
    | { readonly state: 'MOVED_OTHERWISE' };

/**
 * A bill whose tax was moved is settled by that entry. A share of the year
 * recorded later does not reopen it: the year's difference is a correction of
 * December's return (ЗДДС чл. 73 ал. 8), not of each bill. A new decision
 * about the bill itself does, where it leaves another amount for the cost.
 */
export function taxToCostStanding(tax: BillTaxOnAccount, moved: { readonly movedMinor: bigint; readonly decidedSince: boolean } | null): TaxToCostStanding {
    if (!moved) {
        const leftMinor = taxLeftForCost(tax);
        return leftMinor === ZERO ? { state: 'SETTLED' } : { state: 'LEFT', leftMinor };
    }
    const fits = taxLeftForCost({ ...tax, standsMinor: tax.standsMinor + moved.movedMinor }) === moved.movedMinor;
    return moved.decidedSince && !fits ? { state: 'MOVED_OTHERWISE' } : { state: 'SETTLED' };
}
