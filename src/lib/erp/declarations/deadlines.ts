/**
 * When a declaration is due, and until when it is corrected without asking
 * (Inflect Business P24). Pure.
 *
 * Contributions and withheld tax run on two clocks: the first from the month
 * the work was done in, the second from the month the tax was withheld in. The
 * days are nominal: no rule was found that says a 25th moves off a day off, so
 * it is kept and `possiblyUntil` warns (`lib/erp/tax-days`).
 *
 * @module lib/erp/declarations/deadlines
 */
import { contributionsDueOn, monthAfter, monthOfDay, PAYROLL_DUE_DAY } from '@/lib/erp/payroll/deadlines';
import { unmovedDay } from '@/lib/erp/tax-days';
import { addCalendarDays, type CalendarDay } from '@/lib/working-days';
import type { DeclarationKind } from './contract';

/** The rules this file and the record builders follow. Not yet read by an accountant. */
export const DECLARATION_RULES = { code: 'BG_D1_D6_2026/1', review: 'NOT_REVIEWED' } as const;

/**
 * The same for months from January 2027. The fields, the payment codes and the
 * days read in Ordinance Н-13 did not change; what did is where the figures
 * and the activity row come from. НАП's own forms and file layouts for 2027
 * were not seen, so nothing here is fit for a file.
 */
export const DECLARATION_RULES_2027 = {
    code: 'BG_D1_D6_2027/1',
    review: 'NOT_REVIEWED',
    readOn: '2026-12-30',
    activityClassification: 'КИД-2025',
    activityRows: 'Annex 1 of the State Social Security Budget Act 2027',
    openQuestions: ['FORMS_OF_2027_NOT_SEEN', 'WHICH_DECLARATION_CARRIES_THE_VOUCHER_TAX', 'WHETHER_A_25TH_ON_A_DAY_OFF_MOVES'],
} as const;

export function declarationRulesOf(periodLabel: string): typeof DECLARATION_RULES | typeof DECLARATION_RULES_2027 {
    return periodLabel < '2027-01' ? DECLARATION_RULES : DECLARATION_RULES_2027;
}

export function lastDayOfMonth(month: string): CalendarDay {
    return addCalendarDays(`${monthAfter(month)}-01`, -1);
}

/** When a month's first declaration of a kind is due. */
export function declarationDueOn(kind: DeclarationKind, periodLabel: string): CalendarDay {
    return kind === 'CONTRIBUTIONS' ? contributionsDueOn(periodLabel) : `${monthAfter(periodLabel)}-${PAYROLL_DUE_DAY}`;
}

/** Until when a due day that is a day off probably still counts; null for a working day. Nobody confirmed it (`lib/erp/tax-days`). */
export function possiblyUntil(dueOn: CalendarDay): CalendarDay | null {
    return unmovedDay(dueOn).possiblyUntil;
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
