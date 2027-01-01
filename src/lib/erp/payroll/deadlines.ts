/**
 * The months payroll counts in, and when each liability falls due (Inflect
 * Business P23.3). Pure.
 *
 * Contributions fall due on the 25th of the month after the one the work was
 * done in, and a correction's on the 25th after the month it is accrued in.
 * Income tax follows the month it was WITHHELD in, not the one it was earned
 * in: July's pay withheld in August is due on 25 September. A 25th on a day
 * off is not moved: `liabilityDay` says until when it probably still counts.
 * The tax on food vouchers is due by the end of the month after the one they
 * were given in, and that day does move (`lib/erp/tax-days`).
 *
 * It keeps its own month helpers because `lib/erp/books` needs Node's crypto,
 * and the payroll screens load this file.
 *
 * @module lib/erp/payroll/deadlines
 */
import { taxDay, unmovedDay } from '@/lib/erp/tax-days';
import { addCalendarDays, type CalendarDay } from '@/lib/working-days';
import type { PayrollLiability } from './types';

const SERVICE_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export const PAYROLL_DUE_DAY = 25;

/** Whether a value is a month written `YYYY-MM`. */
export function isServiceMonth(value: unknown): value is string {
    return typeof value === 'string' && SERVICE_MONTH.test(value);
}

/** The month a day falls in. */
export function monthOfDay(day: CalendarDay): string {
    return day.slice(0, 7);
}

/** The month after a month. */
export function monthAfter(month: string): string {
    if (!isServiceMonth(month)) throw new RangeError('not a month');
    const [year, number] = month.split('-').map(Number);
    return number === 12 ? `${String(year + 1).padStart(4, '0')}-01` : `${month.slice(0, 4)}-${String(number + 1).padStart(2, '0')}`;
}

const dueAfter = (month: string): CalendarDay => `${monthAfter(month)}-${PAYROLL_DUE_DAY}`;

/** When a service month's contributions fall due. */
export function contributionsDueOn(serviceMonth: string): CalendarDay {
    return dueAfter(serviceMonth);
}

/** When a correction's contributions fall due: after the month it is accrued in. */
export function correctionContributionsDueOn(accrualOn: CalendarDay): CalendarDay {
    return dueAfter(monthOfDay(accrualOn));
}

/** When withheld income tax falls due. */
export function incomeTaxDueOn(withholdingOn: CalendarDay): CalendarDay {
    return dueAfter(monthOfDay(withholdingOn));
}

/** When the tax on food vouchers given in a month falls due: the end of the next month, past any day off. */
export function voucherTaxDueOn(month: string): CalendarDay {
    return taxDay(addCalendarDays(`${monthAfter(monthAfter(month))}-01`, -1)).dueDay;
}

export interface RunDates {
    readonly runKind: 'REGULAR' | 'DELTA';
    readonly periodCode: string;
    readonly accrualOn: CalendarDay;
    readonly paymentOn: CalendarDay;
    readonly withholdingOn: CalendarDay;
}

/**
 * When a run's liability falls due. Deductions owed to somebody else follow
 * that creditor's own terms, which payroll does not hold, so they have no day.
 */
export function liabilityDueOn(liability: PayrollLiability, run: RunDates): CalendarDay | null {
    switch (liability) {
        case 'NET_PAY':
            return run.paymentOn;
        case 'INCOME_TAX':
            return incomeTaxDueOn(run.withholdingOn);
        case 'NET_DEDUCTIONS':
            return null;
        case 'VOUCHER_TAX':
            return voucherTaxDueOn(run.runKind === 'DELTA' ? monthOfDay(run.accrualOn) : run.periodCode);
        default:
            return run.runKind === 'DELTA' ? correctionContributionsDueOn(run.accrualOn) : contributionsDueOn(run.periodCode);
    }
}

/** Liabilities due on a 25th, which is kept on a day off with a warning. */
const DUE_ON_THE_25TH: ReadonlySet<PayrollLiability> = new Set(['INCOME_TAX', 'STATE_INSURANCE', 'SUPPLEMENTARY_PENSION', 'PROFESSIONAL_PENSION', 'HEALTH_INSURANCE']);

/**
 * A liability's due day, and until when it probably still counts where that
 * day is a day off nobody confirmed a rule for. Null for both otherwise.
 */
export function liabilityDay(liability: PayrollLiability, run: RunDates): { readonly dueOn: CalendarDay | null; readonly possiblyUntil: CalendarDay | null } {
    const dueOn = liabilityDueOn(liability, run);
    return { dueOn, possiblyUntil: dueOn !== null && DUE_ON_THE_25TH.has(liability) ? unmovedDay(dueOn).possiblyUntil : null };
}
