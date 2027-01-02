/**
 * One person's year, out of their approved payslips (Inflect Business P32.3).
 * Pure.
 *
 * A correction restates its whole month, so what a run gave is its payslip
 * less the one before it for the same employment and month. Each run counts in
 * the year it was paid in, so a correction paid in January changes the next
 * year and leaves this one as it was.
 */
import type { PayslipFigures } from '@/lib/erp/payroll/types';
import { NO_MONTHLY_RELIEF, type MonthlyReliefAmounts, type PayrollYear } from './contract';

export interface YearSlip {
    readonly employmentId: string;
    readonly periodCode: string;
    readonly sequence: number;
    /** Paid in the year asked about. An earlier payslip is only what a correction is measured against. */
    readonly counts: boolean;
    readonly figures: PayslipFigures;
}

export const EMPTY_PAYROLL_YEAR: PayrollYear = {
    taxableMinor: 0, contributionsMinor: 0, taxMinor: 0, sickPayMinor: 0, untaxedSickPayMinor: 0, exemptMinor: 0, vouchersMinor: 0, reliefs: NO_MONTHLY_RELIEF, typedReliefMinor: 0,
};

const number = (v: number | string | undefined): number => (typeof v === 'number' ? v : 0);

function slipAmounts(f: PayslipFigures): PayrollYear {
    const byKey = new Map(f.lines.map((l) => [l.key, l]));
    const total = (code: string) => f.lines.filter((l) => l.code === code).reduce((n, l) => n + l.amountMinor, 0);
    const base = byKey.get('tax-base')?.operands ?? {};
    const voucher = byKey.get('voucher-tax')?.operands;
    const capacity = total('REDUCED_CAPACITY_RELIEF');
    const child = byKey.get('relief:children');
    // Where the income ran out, the children's own amount is taken first.
    const children = child ? Math.min(child.amountMinor, number(child.operands.childrenMinor)) : 0;
    const disabledChildren = (child?.amountMinor ?? 0) - children;
    const untaxedSickPayMinor = number(base.untaxedSickPayMinor);
    return {
        taxableMinor: number(base.taxableCashMinor) + number(base.taxableBenefitsMinor), contributionsMinor: number(base.employeeContributionsMinor), taxMinor: f.totals.incomeTaxMinor,
        sickPayMinor: total('EMPLOYER_SICK_PAY') - untaxedSickPayMinor, untaxedSickPayMinor, exemptMinor: total('EXEMPT_ALLOWANCE'),
        vouchersMinor: voucher ? number(voucher.vouchersMinor) - number(voucher.taxedMinor) : total('FOOD_VOUCHER'),
        reliefs: { ...NO_MONTHLY_RELIEF, capacity, children, disabledChildren },
        typedReliefMinor: number(base.reliefMinor) - capacity - children - disabledChildren,
    };
}

const reliefsOf = (a: MonthlyReliefAmounts, b: MonthlyReliefAmounts, sign: 1 | -1): MonthlyReliefAmounts => ({
    capacity: a.capacity + sign * b.capacity, insurance: a.insurance + sign * b.insurance, lifeHealth: a.lifeHealth + sign * b.lifeHealth,
    children: a.children + sign * b.children, disabledChildren: a.disabledChildren + sign * b.disabledChildren,
});
const combine = (a: PayrollYear, b: PayrollYear, sign: 1 | -1): PayrollYear => ({
    taxableMinor: a.taxableMinor + sign * b.taxableMinor, contributionsMinor: a.contributionsMinor + sign * b.contributionsMinor, taxMinor: a.taxMinor + sign * b.taxMinor,
    sickPayMinor: a.sickPayMinor + sign * b.sickPayMinor, untaxedSickPayMinor: a.untaxedSickPayMinor + sign * b.untaxedSickPayMinor, exemptMinor: a.exemptMinor + sign * b.exemptMinor, vouchersMinor: a.vouchersMinor + sign * b.vouchersMinor,
    reliefs: reliefsOf(a.reliefs, b.reliefs, sign), typedReliefMinor: a.typedReliefMinor + sign * b.typedReliefMinor,
});

/** What the person was given in the year, over every employment with this employer. */
export function payrollYearOf(slips: readonly YearSlip[]): PayrollYear {
    const before = new Map<string, PayrollYear>();
    let year = EMPTY_PAYROLL_YEAR;
    for (const s of [...slips].sort((a, b) => a.sequence - b.sequence)) {
        const month = `${s.employmentId}:${s.periodCode}`;
        const now = slipAmounts(s.figures);
        if (s.counts) year = combine(year, combine(now, before.get(month) ?? EMPTY_PAYROLL_YEAR, -1), 1);
        before.set(month, now);
    }
    return year;
}
