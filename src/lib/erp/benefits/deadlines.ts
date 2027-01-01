/**
 * When a certificate to НОИ is due (Inflect Business P24.2). Pure.
 *
 * The clock runs from the day the employee handed the paper over, never from
 * the day it was issued: a note of 31 July handed over on 3 August is due by
 * 10 September. No rule was found that moves a 10th off a day off (see
 * `lib/erp/tax-days`), so the legal day stays the 10th and `fileBy` names the
 * last working day before it.
 *
 * @module lib/erp/benefits/deadlines
 */
import { monthAfter, monthOfDay } from '@/lib/erp/payroll/deadlines';
import { addCalendarDays, isWorkingDay, type CalendarDay } from '@/lib/working-days';

const DUE_DAY = '10';
/** Working days to file again what НОИ would not accept. */
export const REFILE_WORKING_DAYS = 3;

/** The 10th of the month after the one the paper was handed over in. */
export function certificateDueOn(presentedOn: CalendarDay): CalendarDay {
    return `${monthAfter(monthOfDay(presentedOn))}-${DUE_DAY}`;
}

/** The last working day on or before a legal day. */
export function fileBy(dueOn: CalendarDay): CalendarDay {
    let day = dueOn;
    while (!isWorkingDay(day)) day = addCalendarDays(day, -1);
    return day;
}

/** Three working days after НОИ returned it. */
export function refileDueOn(returnedOn: CalendarDay): CalendarDay {
    let day = returnedOn;
    for (let left = REFILE_WORKING_DAYS; left > 0; ) {
        day = addCalendarDays(day, 1);
        if (isWorkingDay(day)) left -= 1;
    }
    return day;
}

/** НОИ takes no correction or deletion after 30 June of the year after the one it is about, unless it orders one. */
export function lastCorrectionOn(leaveFrom: CalendarDay): CalendarDay {
    return `${Number(leaveFrom.slice(0, 4)) + 1}-06-30`;
}

/**
 * A certificate deleted for a wrong field is presented anew by the last day for
 * corrections once its first due day has passed: that day is gone for good.
 */
export function presentAgainDueOn(dueOn: CalendarDay, leaveFrom: CalendarDay, today: CalendarDay): CalendarDay {
    const last = lastCorrectionOn(leaveFrom);
    return dueOn < today && today <= last ? last : dueOn;
}

/** The employer keeps the paper five years, counted from 1 January after the year it was handed over. */
export function keepUntil(presentedOn: CalendarDay): CalendarDay {
    return `${Number(presentedOn.slice(0, 4)) + 5}-12-31`;
}
