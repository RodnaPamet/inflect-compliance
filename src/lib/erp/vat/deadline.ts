/** When a period's VAT return and VIES statement are due (Inflect Business P17). Pure. */
import { addCalendarDays, isWorkingDay } from '@/lib/working-days';
import { nextPeriodCode } from '../books';
import type { ErpTaxRuleset } from './ruleset';

export interface TaxDeadline {
    /** The day the law names: the 14th of the following month. */
    readonly nominalDay: string;
    /** The last day that still counts, moved past days that are not working days (ДОПК чл. 22 ал. 7). */
    readonly dueDay: string;
    readonly moved: boolean;
    readonly timeZone: 'Europe/Sofia';
}

/**
 * A nil period is due like any other. The official calendar's yearly swaps of
 * working days are not in the calendar this reads, so a reviewer checks a
 * moved date against НАП's own.
 */
export function taxDeadline(ruleset: ErpTaxRuleset, periodCode: string): TaxDeadline {
    const nominalDay = `${nextPeriodCode(periodCode)}-${String(ruleset.deadlineDay).padStart(2, '0')}`;
    let dueDay = nominalDay;
    while (!isWorkingDay(dueDay)) dueDay = addCalendarDays(dueDay, 1);
    return { nominalDay, dueDay, moved: dueDay !== nominalDay, timeZone: 'Europe/Sofia' };
}
