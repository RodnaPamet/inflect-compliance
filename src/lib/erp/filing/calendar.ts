/**
 * When a corporate tax return or a SAF-T file is due (Inflect Business P19).
 * Pure and client-safe.
 *
 * An obligation nobody can date is said to have no date: the deadline of an
 * on-demand file is the one НАП names in its request.
 */
import { addCalendarDays, isWorkingDay } from '@/lib/working-days';
import { nextPeriodCode } from '../books';
import { datasetKindOf, filingPeriodBounds, type ErpPacketService } from './contract';

export interface FilingDeadline {
    /** The day the law names. */
    readonly nominalDay: string;
    /** The last day that still counts, past days that are not working days (ДОПК чл. 22 ал. 7). */
    readonly dueDay: string;
    readonly moved: boolean;
}

function onWorkingDay(nominalDay: string): FilingDeadline {
    let dueDay = nominalDay;
    while (!isWorkingDay(dueDay)) dueDay = addCalendarDays(dueDay, 1);
    return { nominalDay, dueDay, moved: dueDay !== nominalDay };
}

/**
 * Article 92 (ЗКПО) and the annual SAF-T file: 30 June of the next year. The
 * monthly SAF-T file (ДОПК чл. 71и): the last day of the following month.
 */
export function filingDeadline(service: ErpPacketService, periodLabel: string): FilingDeadline | null {
    const kind = datasetKindOf(service, periodLabel);
    if (kind === 'ANNUAL_RETURN' || kind === 'ANNUAL') return onWorkingDay(`${Number(periodLabel) + 1}-06-30`);
    if (kind === 'MONTHLY') return onWorkingDay(filingPeriodBounds(nextPeriodCode(periodLabel)).endsOn);
    return null;
}
