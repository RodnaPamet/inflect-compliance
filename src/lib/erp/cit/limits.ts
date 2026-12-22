/**
 * What the Corporate Income Tax Act limits by a share of a result: donations
 * (чл. 31) and interest (чл. 43 and 43а) (Inflect Business P19). Pure.
 *
 * A share that does not come out in whole cents is taken DOWN: a limit never
 * recognises a cent more than the law's share. Only the tax row is rounded
 * half up.
 */
import type { CitDonations, CitInterestInputs } from './contract';
import type { CitRuleset } from './ruleset';

const ZERO = BigInt(0);
const WHOLE_BP = BigInt(10_000);

export const atLeastZero = (v: bigint): bigint => (v > ZERO ? v : ZERO);
export const lesser = (a: bigint, b: bigint): bigint => (a < b ? a : b);

/** A share of a non-negative amount, down to the cent. */
export function shareDown(minor: bigint, bp: number): bigint {
    return (atLeastZero(minor) * BigInt(bp)) / WHOLE_BP;
}

export interface DonationLimit {
    readonly givenMinor: bigint;
    readonly recognisedMinor: bigint;
    /** Added back as an expense чл. 26 refuses. */
    readonly refusedMinor: bigint;
}

/** With an accounting loss nothing is recognised: every limit is a share of a profit. */
export function donationLimit(ruleset: CitRuleset, accountingResultMinor: bigint, d: CitDonations): DonationLimit {
    const { limit10Bp, limit50Bp, limit15Bp, togetherBp } = ruleset.donations;
    const within = [[d.limit10, limit10Bp], [d.limit50, limit50Bp], [d.limit15, limit15Bp]] as const;
    const each = within.reduce((sum, [given, bp]) => sum + lesser(BigInt(given), shareDown(accountingResultMinor, bp)), ZERO);
    const recognisedMinor = lesser(each, shareDown(accountingResultMinor, togetherBp));
    const givenMinor = within.reduce((sum, [given]) => sum + BigInt(given), BigInt(d.outside));
    return { givenMinor, recognisedMinor, refusedMinor: givenMinor - recognisedMinor };
}

export interface InterestLimit {
    /** Refused by чл. 43; null when debt is low enough that the article does not apply. */
    readonly thinMinor: bigint | null;
    /** Refused by чл. 43а; null while net borrowing cost is within the threshold. */
    readonly excessMinor: bigint | null;
    /** The row the larger of the two goes on; null when nothing is refused. */
    readonly appliedCode: '7060' | '7070' | null;
    readonly refusedMinor: bigint;
}

/**
 * чл. 43 and чл. 43а on the stated inputs. When both refuse something the
 * larger amount is added, on its own row (чл. 43а, ал. 9).
 */
export function interestLimit(
    ruleset: CitRuleset, i: CitInterestInputs,
    figures: { readonly accountingResultMinor: bigint; /** Before losses and before either article. */ readonly taxResultMinor: bigint; readonly taxDepreciationMinor: bigint },
): InterestLimit {
    const scoped = BigInt(i.scopedExpense);
    const debt = BigInt(i.debtOpening) + BigInt(i.debtClosing);
    const equity = BigInt(i.equityOpening) + BigInt(i.equityClosing);
    let thinMinor: bigint | null = null;
    // Both sides are opening plus closing, so the halves of the two averages cancel.
    if (debt > equity * BigInt(ruleset.thinCapitalisation.debtToEquity)) {
        const beforeInterest = figures.accountingResultMinor + BigInt(i.allExpense) - BigInt(i.allIncome);
        thinMinor = atLeastZero(scoped - BigInt(i.allIncome) - shareDown(beforeInterest, ruleset.thinCapitalisation.resultShareBp));
    }
    const costs = BigInt(i.borrowingCosts);
    const income = BigInt(i.borrowingIncome);
    const net = costs - income;
    let excessMinor: bigint | null = null;
    if (net > BigInt(ruleset.interestLimit.thresholdMinor)) {
        const before = figures.taxResultMinor + figures.taxDepreciationMinor - income + costs;
        excessMinor = atLeastZero(net - shareDown(before, ruleset.interestLimit.shareBp));
    }
    const [thin, excess] = [thinMinor ?? ZERO, excessMinor ?? ZERO];
    const refusedMinor = thin > excess ? thin : excess;
    const appliedCode = refusedMinor === ZERO ? null : thin >= excess ? '7060' : '7070';
    return { thinMinor, excessMinor, appliedCode, refusedMinor };
}
