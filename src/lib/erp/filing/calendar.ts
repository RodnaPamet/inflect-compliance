/**
 * When a corporate tax return or a SAF-T file is due (Inflect Business P19).
 * Pure and client-safe.
 *
 * An obligation nobody can date is said to have no date: the deadline of an
 * on-demand file is the one НАП names in its request.
 */
import { taxDay, type TaxDay } from '@/lib/erp/tax-days';
import { nextPeriodCode } from '../books';
import { datasetKindOf, filingPeriodBounds, type ErpPacketService } from './contract';

/** Both move past days that are not working days (ДОПК чл. 22 ал. 7). */
export type FilingDeadline = TaxDay;

/**
 * Article 92 (ЗКПО) and the annual SAF-T file: 30 June of the next year. The
 * monthly SAF-T file (ДОПК чл. 71к ал. 1): the last day of the following month.
 */
export function filingDeadline(service: ErpPacketService, periodLabel: string): FilingDeadline | null {
    const kind = datasetKindOf(service, periodLabel);
    if (kind === 'ANNUAL_RETURN' || kind === 'ANNUAL') return taxDay(`${Number(periodLabel) + 1}-06-30`);
    if (kind === 'MONTHLY') return taxDay(filingPeriodBounds(nextPeriodCode(periodLabel)).endsOn);
    return null;
}
