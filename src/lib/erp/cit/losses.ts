/**
 * Carrying tax losses forward, чл. 70 to 74 (Inflect Business P19). Pure.
 *
 * The oldest loss goes first, and the right is chosen once, in the first
 * profitable year: not chosen then, it is gone. What an earlier year could
 * have used and did not is used all the same, so a loss is stated with
 * everything consumed so far, not only what was deducted.
 */
import type { CitLossElection, CitLossPlan, CitLossUse } from './contract';
import { atLeastZero, lesser, shareDown } from './limits';
import type { CitLossRule } from './ruleset';

const ZERO = BigInt(0);

export interface CitLoss {
    readonly year: number;
    /** As it arose. */
    readonly amountMinor: bigint;
    /** Consumed in the years before this one. */
    readonly usedMinor: bigint;
}

/** The last tax year a loss may be used in under a set of rules; null when it had expired before they came in. */
export function lastLossYear(rule: CitLossRule, lossYear: number): number | null {
    return rule.oldestYear !== null && lossYear < rule.oldestYear ? null : lossYear + rule.termYears;
}

export function planLosses(input: {
    readonly taxYear: number;
    readonly rule: CitLossRule;
    readonly nextYear: CitLossRule;
    /** The tax result before losses; a negative one is this year's own loss. */
    readonly resultMinor: bigint;
    readonly election: CitLossElection | null;
    readonly losses: readonly CitLoss[];
}): CitLossPlan {
    const base = atLeastZero(input.resultMinor);
    const cap = shareDown(base, input.rule.capBp);
    const rightLost = input.election === 'NOT_ELECTED';
    let left = input.election === 'ELECTED' ? cap : ZERO;
    let deducted = ZERO;
    const years: CitLossUse[] = [...input.losses].sort((a, b) => a.year - b.year).map((loss) => {
        const opening = loss.amountMinor - loss.usedMinor;
        const usableUntil = lastLossYear(input.rule, loss.year);
        const expired = opening > ZERO && (usableUntil === null || usableUntil < input.taxYear);
        const used = expired || rightLost ? ZERO : lesser(opening, left);
        left -= used;
        deducted += used;
        const rest = opening - used;
        const nextLast = lastLossYear(input.nextYear, loss.year);
        const goesOn = !expired && !rightLost && rest > ZERO && nextLast !== null && nextLast > input.taxYear;
        const state = rightLost && opening > ZERO ? 'RIGHT_LOST' : rest === ZERO ? 'USED_UP' : goesOn ? 'CARRIED' : 'EXPIRED';
        return {
            year: loss.year, openingMinor: opening.toString(), usedMinor: used.toString(), leftMinor: (goesOn ? rest : ZERO).toString(),
            lastYear: goesOn ? nextLast : null, state,
        };
    });
    if (input.resultMinor < ZERO) {
        const arising = (-input.resultMinor).toString();
        years.push({ year: input.taxYear, openingMinor: arising, usedMinor: '0', leftMinor: arising, lastYear: lastLossYear(input.nextYear, input.taxYear), state: 'ARISING' });
    }
    return { baseMinor: base.toString(), capMinor: cap.toString(), deductedMinor: deducted.toString(), years };
}
