/**
 * How a duty's day moves off a day that is not a working one (Inflect
 * Business P30.3). Pure and client-safe.
 *
 * A TAX term that ends on a day off ends on the next working day (ДОПК чл. 22
 * ал. 7). Whether the 25th of contributions, НОИ's 10th and the Commercial
 * Register's seven days move too was not read in a law, so those stay where
 * they are, and the later day is only said as a possibility. The walk itself is
 * `tax-days.ts`, which payroll, VAT and the filings use too.
 *
 * @module lib/erp/duties/dates
 */
import { onWorkingDay } from '@/lib/erp/tax-days';
import { addCalendarDays, isWorkingDay, type CalendarDay } from '@/lib/working-days';

export interface DutyDay {
    /** The day the law names. */
    readonly nominalDay: CalendarDay;
    /** The last day to count on. */
    readonly dueDay: CalendarDay;
    readonly moved: boolean;
    /** The next working day, where nobody read whether the term moves to it. */
    readonly possiblyUntil: CalendarDay | null;
}

/** A tax term. */
export function movedDay(nominalDay: CalendarDay): DutyDay {
    const dueDay = onWorkingDay(nominalDay);
    return { nominalDay, dueDay, moved: dueDay !== nominalDay, possiblyUntil: null };
}

/** A term nobody read a moving rule for. */
export function fixedDay(nominalDay: CalendarDay): DutyDay {
    const later = onWorkingDay(nominalDay);
    return { nominalDay, dueDay: nominalDay, moved: false, possiblyUntil: later === nominalDay ? null : later };
}

/** The working day `count` working days after a day. */
export function workingDaysAfter(day: CalendarDay, count: number): CalendarDay {
    let at = day;
    for (let left = count; left > 0; ) {
        at = addCalendarDays(at, 1);
        if (isWorkingDay(at)) left -= 1;
    }
    return at;
}
