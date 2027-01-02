/**
 * Paid leave (Inflect Business P22.3). Pure.
 *
 * What a person may take is what they brought in, plus what they have earned,
 * less what they took. Earned leave is worked out from the contract versions
 * each time, never stored: each calendar year gives the yearly days in force,
 * day by day, over the days of that year, rounded to a whole day (half up).
 *
 * Assumptions for the HR lead to confirm: a request is checked against what
 * will be earned by the end of its last day's year, so leave may be taken
 * ahead within a year; and unpaid leave does not shorten what is earned.
 *
 * @module lib/erp/hr/leave
 */
import type { CalendarDay } from '@/lib/working-days';
import { eachDay, versionInForce, type ContractTerms } from './contracts';

/** Days of leave given for one calendar year. */
export interface YearDays {
    readonly year: number;
    readonly days: number;
}

export interface LeaveMovement {
    readonly entryKind: 'OPENING' | 'TAKEN' | 'RETURNED';
    /** Signed: TAKEN is negative. */
    readonly days: number;
}

export interface LeaveBalance {
    readonly opening: number;
    readonly earned: number;
    /** Taken less what was given back, as a positive figure. */
    readonly taken: number;
    readonly available: number;
    readonly through: CalendarDay;
}

/** The days of paid leave earned from `startOn` through `through`, year by year. */
export function earnedLeaveByYear(
    versions: readonly ContractTerms[],
    startOn: CalendarDay,
    endedOn: CalendarDay | null,
    through: CalendarDay,
): YearDays[] {
    const last = endedOn !== null && endedOn < through ? endedOn : through;
    const years: YearDays[] = [];
    for (let year = Number(startOn.slice(0, 4)); year <= Number(last.slice(0, 4)); year++) {
        const from = startOn > `${year}-01-01` ? startOn : `${year}-01-01`;
        const to = last < `${year}-12-31` ? last : `${year}-12-31`;
        if (to < from) continue;
        const sum = eachDay(from, to).reduce((n, d) => {
            const terms = versionInForce(versions, d);
            // A fixed term that ran out earns nothing more, recorded as ended or not.
            return !terms || (terms.termEndsOn !== null && d > terms.termEndsOn) ? n : n + terms.annualLeaveDays;
        }, 0);
        const yearDays = eachDay(`${year}-01-01`, `${year}-12-31`).length;
        years.push({ year, days: Math.floor((2 * sum + yearDays) / (2 * yearDays)) });
    }
    return years;
}

/** The days of paid leave earned from `startOn` through `through`. */
export function earnedLeaveDays(
    versions: readonly ContractTerms[], startOn: CalendarDay, endedOn: CalendarDay | null, through: CalendarDay,
): number {
    return earnedLeaveByYear(versions, startOn, endedOn, through).reduce((n, y) => n + y.days, 0);
}

/** The balance through a day, from the ledger and what was earned. */
export function leaveBalance(movements: readonly LeaveMovement[], earned: number, through: CalendarDay): LeaveBalance {
    const sum = (kinds: readonly LeaveMovement['entryKind'][]) =>
        movements.filter((m) => kinds.includes(m.entryKind)).reduce((n, m) => n + m.days, 0);
    const opening = sum(['OPENING']);
    // `0 -` rather than a unary minus: nothing taken is 0, not -0.
    const taken = 0 - sum(['TAKEN', 'RETURNED']);
    return { opening, earned, taken, available: opening + earned - taken, through };
}

/** The day a request is checked through: the end of its last day's year. */
export function leaveCheckDay(endsOn: CalendarDay): CalendarDay {
    return `${endsOn.slice(0, 4)}-12-31`;
}
