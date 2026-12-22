/**
 * Advance payments of corporate tax, чл. 83 to 91 (Inflect Business P19):
 * next year's instalments, and whether this year's were too low. Pure.
 */
import { addCalendarDays, isWorkingDay } from '@/lib/working-days';
import type { CitAdvanceCheck, CitInstalment, CitNextAdvances, CitNextYear } from './contract';
import type { CitRuleset } from './ruleset';

const ZERO = BigInt(0);
const WHOLE_BP = BigInt(10_000);

/** Half up to the cent; the amount is never negative here. */
export function divideHalfUp(value: bigint, by: bigint): bigint {
    return (value * BigInt(2) + by) / (by * BigInt(2));
}

function instalment(part: string, nominalDay: string, amountMinor: bigint): CitInstalment {
    let dueDay = nominalDay;
    while (!isWorkingDay(dueDay)) dueDay = addCalendarDays(dueDay, 1);
    return { part, nominalDay, dueDay, amountMinor: amountMinor.toString() };
}

/** January to March fall together in April, and December is due at its start. */
function monthlyDay(year: number, month: number): string {
    if (month <= 3) return `${year}-04-15`;
    return month === 12 ? `${year}-12-01` : `${year}-${String(month).padStart(2, '0')}-15`;
}

/** The advances of the year after the tax year. There is no instalment for the fourth quarter. */
export function nextAdvances(ruleset: CitRuleset, taxYear: number, stated: CitNextYear): CitNextAdvances {
    const year = taxYear + 1;
    const sales = BigInt(stated.netSales);
    const isNew = stated.formedInYear !== null && stated.formedInYear >= taxYear;
    const owed = isNew || sales <= BigInt(ruleset.nextAdvances.noneUpToMinor) ? 'NONE'
        : sales <= BigInt(ruleset.nextAdvances.quarterlyUpToMinor) ? 'QUARTERLY' : 'MONTHLY';
    const chosen = owed === 'NONE' && stated.choosesQuarterly;
    const regime = chosen ? 'QUARTERLY' : owed;
    const taxOf = (parts: number) => divideHalfUp(BigInt(stated.forecastProfit) * BigInt(ruleset.rateBp), WHOLE_BP * BigInt(parts));
    const instalments = regime === 'NONE' ? []
        : regime === 'QUARTERLY'
            ? ([['Q1', '04-15'], ['Q2', '07-15'], ['Q3', '12-01']] as const).map(([part, day]) => instalment(part, `${year}-${day}`, taxOf(4)))
            : Array.from({ length: 12 }, (_, i) => instalment(String(i + 1).padStart(2, '0'), monthlyDay(year, i + 1), taxOf(12)));
    return {
        year, regime, why: chosen ? 'CHOSEN' : isNew ? 'NEW_COMPANY' : 'NET_SALES',
        declareFrom: `${year}-03-01`, declareBy: `${year}-04-15`, changeBy: `${year}-11-15`, instalments,
    };
}

/** чл. 89: how much of the year's tax the advances should have covered and did not. */
export function advanceCheck(ruleset: CitRuleset, regime: 'MONTHLY' | 'QUARTERLY', taxMinor: bigint, determinedMinor: bigint): CitAdvanceCheck {
    const r = ruleset.advanceInterest;
    const exact = taxMinor * BigInt(regime === 'MONTHLY' ? r.monthlyTaxBp : r.quarterlyTaxBp) - determinedMinor * BigInt(r.advancesBp);
    const excess = exact > ZERO ? divideHalfUp(exact, WHOLE_BP) : -divideHalfUp(-exact, WHOLE_BP);
    return {
        regime, taxMinor: taxMinor.toString(), determinedMinor: determinedMinor.toString(), excessMinor: excess.toString(),
        interestFrom: r.from, interestTo: r.to, interestDays: r.days,
    };
}
