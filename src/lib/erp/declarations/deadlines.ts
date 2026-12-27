/**
 * When a declaration is due, and until when it is corrected without asking
 * (Inflect Business P24). Pure.
 *
 * Contributions and withheld tax run on two clocks: the first from the month
 * the work was done in, the second from the month the tax was withheld in. The
 * days are nominal: no rule was found that moves a 25th off a day off.
 *
 * @module lib/erp/declarations/deadlines
 */
import { contributionsDueOn, monthAfter, monthOfDay, PAYROLL_DUE_DAY } from '@/lib/erp/payroll/deadlines';
import { addCalendarDays, type CalendarDay } from '@/lib/working-days';
import type { DeclarationKind } from './contract';

/** The rules this file and the record builders follow. Not yet read by an accountant. */
export const DECLARATION_RULES = { code: 'BG_D1_D6_2026/1', review: 'NOT_REVIEWED' } as const;

export function lastDayOfMonth(month: string): CalendarDay {
    return addCalendarDays(`${monthAfter(month)}-01`, -1);
}

/** When a month's first declaration of a kind is due. */
export function declarationDueOn(kind: DeclarationKind, periodLabel: string): CalendarDay {
    return kind === 'CONTRIBUTIONS' ? contributionsDueOn(periodLabel) : `${monthAfter(periodLabel)}-${PAYROLL_DUE_DAY}`;
}

/** Pay accrued after the first due day is declared by the end of the month it is accrued in. */
export function lateAccrualDueOn(accrualOn: CalendarDay): CalendarDay {
    return lastDayOfMonth(monthOfDay(accrualOn));
}

/** Declaration 1 is filed and corrected until 30 April of the next year; afterwards the authority permits it. */
export function recordFreeUntil(periodLabel: string): CalendarDay {
    return `${Number(periodLabel.slice(0, 4)) + 1}-04-30`;
}

/** A column of declaration 6 is corrected freely until the end of the second month after the one it became due in. */
export function columnFreeUntil(columnDay: CalendarDay): CalendarDay {
    return lastDayOfMonth(monthAfter(monthAfter(monthOfDay(columnDay))));
}

/** A refused declaration is filed again within seven days of the refusal. */
export function refileDueOn(refusedOn: CalendarDay): CalendarDay {
    return addCalendarDays(refusedOn, 7);
}
