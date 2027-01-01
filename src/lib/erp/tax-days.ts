/**
 * What a statutory day becomes when nobody works on it (P29). Pure and
 * client-safe.
 *
 * A TAX term that ends on a day off ends on the next working day (ДОПК чл. 22
 * ал. 7). Whether that reaches the 25th, when contributions, declarations 1
 * and 6 and the tax on wages are due, is an inference from ДОПК чл. 1, and for
 * НОИ's 10th no rule was found at all. Those two stay on the day the law
 * names: a person is told that the day is a day off and until when it PROBABLY
 * still counts, and files by the earlier one until an accountant answers.
 *
 * The days off are the Labour Code's (чл. 154). A day the Council of Ministers
 * moves for one year is not known here.
 *
 * @module lib/erp/tax-days
 */
import { addCalendarDays, isWorkingDay, type CalendarDay } from '@/lib/working-days';

/** What was read and what was not. An accountant reviews exactly this content, by its hash, and a changed answer is a new code. */
export const TAX_DAY_RULES = {
    code: 'BG-TAX-DAYS-2027-01',
    /** Duties whose day moves to the next working day. */
    moves: ['VAT_RETURN', 'CORPORATE_TAX_RETURN', 'CORPORATE_TAX_ADVANCE', 'VOUCHER_TAX', 'SAFT_FILE'],
    /** Duties whose day is kept, with a warning. */
    warns: [
        { duty: 'NOI_CERTIFICATE', day: 10 },
        { duty: 'CONTRIBUTIONS', day: 25 },
        { duty: 'DECLARATIONS_1_AND_6', day: 25 },
        { duty: 'INCOME_TAX_ON_WAGES', day: 25 },
    ],
    sources: [
        { rule: 'moves', citation: 'Tax and Social Insurance Procedure Code art. 22(7), consolidated copy to State Gazette 69 of 2026', url: 'www.registryagency.bg' },
        { rule: 'warns', citation: 'Tax and Social Insurance Procedure Code art. 1 covers contributions; the Social Insurance Code has no rule of its own', url: 'www.noi.bg/wp-content/uploads/KCO-7.pdf' },
        { rule: 'daysOff', citation: 'Labour Code art. 154(1) and (2)', url: 'www.noi.bg/wp-content/uploads/KT-2.pdf' },
    ],
} as const;

export interface TaxDay {
    /** The day the law names. */
    readonly nominalDay: CalendarDay;
    /** The last day that still counts. */
    readonly dueDay: CalendarDay;
    readonly moved: boolean;
}

export interface KeptDay {
    readonly nominalDay: CalendarDay;
    /** Always the day the law names. */
    readonly dueDay: CalendarDay;
    /** Until when it probably still counts; null when the day is a working day. Nobody relies on it. */
    readonly possiblyUntil: CalendarDay | null;
}

/** The day itself when people work on it, and the next one when they do not. */
export function onWorkingDay(day: CalendarDay): CalendarDay {
    let at = day;
    while (!isWorkingDay(at)) at = addCalendarDays(at, 1);
    return at;
}

/** A term that moves off a day off. */
export function taxDay(nominalDay: CalendarDay): TaxDay {
    const dueDay = onWorkingDay(nominalDay);
    return { nominalDay, dueDay, moved: dueDay !== nominalDay };
}

/** A term that is not moved until somebody qualified says it may be. */
export function unmovedDay(nominalDay: CalendarDay): KeptDay {
    const next = onWorkingDay(nominalDay);
    return { nominalDay, dueDay: nominalDay, possiblyUntil: next === nominalDay ? null : next };
}
