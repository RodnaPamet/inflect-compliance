/**
 * How much of what a month's late bills put on its VAT accounts is accounted
 * for by the later return that claims them (docs/reasoning/ROADMAP.md, F4).
 * Pure.
 *
 * A bill may be claimed in a later month with no second person, so a claim is
 * believed only where the books say the same: the bill stands on one VAT
 * account, for exactly the tax the claim is about or exactly what is claimed,
 * and only the claimed part is accounted for. Everything else stays a
 * difference of the month. A bill taken back out of the books and claimed
 * nowhere takes its amount out of what the claimed ones and those a second
 * person moved added, so one entered again is not counted twice. On its own it
 * accounts for nothing.
 *
 * Tax moved to the bill's cost left the VAT account by an entry the product
 * worked out itself. That entry is accounted for as it stands, and so is as
 * much of the bill's own posting, whoever claims the rest and whatever share
 * of the year is recorded later.
 */

/** One bill's own posting on the month's VAT accounts, in cents, a debit positive. */
export interface LateBill {
    /** What it posted before the month's return was prepared: a person has seen that. */
    readonly beforeMinor: bigint;
    readonly afterMinor: bigint;
    /** How many of the VAT accounts it still stands on. */
    readonly accounts: number;
    readonly claim:
        /** Reported nowhere. */
        | 'NONE'
        /** Reported, and not by a plain claim in a later month. */
        | 'OTHER'
        /** What the later return takes as credit, and the whole tax it takes it from. */
        | { readonly creditMinor: bigint; readonly taxMinor: bigint };
    /** What entries to the bill's cost put on those accounts before the return and after it: a credit, so negative. */
    readonly toCost?: { readonly beforeMinor: bigint; readonly afterMinor: bigint };
}

const ZERO = BigInt(0);
/** The part of `amount` between nothing and `end`, whichever side of nothing that is. */
function within(amount: bigint, end: bigint): bigint {
    const [low, high] = end < ZERO ? [end, ZERO] : [ZERO, end];
    return amount < low ? low : amount > high ? high : amount;
}

/** `movedMinor` is what the bills a second person moved added. The caller accounts for it; here it only meets what was taken back. */
export function claimedLaterMinor(bills: readonly LateBill[], movedMinor = ZERO): bigint {
    let claimed = ZERO;
    let takenBack = ZERO;
    let toCost = ZERO;
    for (const b of bills) {
        const moved = b.toCost ? -(b.toCost.beforeMinor + b.toCost.afterMinor) : ZERO;
        toCost += b.toCost?.afterMinor ?? ZERO;
        const stands = b.beforeMinor + b.afterMinor;
        if (b.claim === 'NONE' && b.accounts === 0) {
            takenBack += b.afterMinor;
        } else if (typeof b.claim !== 'string' && b.accounts === 1 && (stands === b.claim.taxMinor || stands === b.claim.creditMinor)) {
            // What stood here before the return was prepared is covered first.
            claimed += within(b.claim.creditMinor + moved - b.beforeMinor, b.afterMinor);
        } else if (moved > b.beforeMinor) {
            claimed += within(moved - b.beforeMinor, b.afterMinor);
        }
    }
    return toCost + claimed + within(takenBack, -(claimed + (movedMinor > ZERO ? movedMinor : ZERO)));
}
