/**
 * What a correction changes (Inflect Business P23.3). Pure.
 *
 * The month is calculated again from what is approved now, and a correction
 * carries only the difference from EVERYTHING already approved for it: the
 * original and each earlier correction. So a second correction never pays the
 * first one again, and a payslip already approved is never touched. Every
 * figure is signed: a negative one is taken back.
 *
 * @module lib/erp/payroll/delta
 */
import { PAYROLL_FUNDS, type FundAmount, type PayslipDelta, type PayslipFigures, type PayslipTotals } from './types';

/** Money approved for one person and month, or for many: totals and funds, signed. */
export interface PayAmounts {
    readonly totals: PayslipTotals;
    readonly funds: readonly FundAmount[];
}

export const ZERO_TOTALS: PayslipTotals = {
    cashGrossMinor: 0,
    benefitsInKindMinor: 0,
    insurableBaseMinor: 0,
    employeeContributionsMinor: 0,
    employerContributionsMinor: 0,
    taxBaseMinor: 0,
    incomeTaxMinor: 0,
    netDeductionsMinor: 0,
    netPayMinor: 0,
    employerCostMinor: 0,
};

const TOTAL_KEYS = Object.keys(ZERO_TOTALS) as (keyof PayslipTotals)[];
const FUND_KEYS = ['baseMinor', 'employerMinor', 'employeeMinor'] as const;

function combine(a: PayAmounts, b: PayAmounts, of: (x: number, y: number) => number): PayAmounts {
    // The tax on vouchers is said only where either side says it: a month without that rule keeps the totals it had.
    const keys = a.totals.voucherTaxMinor === undefined && b.totals.voucherTaxMinor === undefined ? TOTAL_KEYS : ([...TOTAL_KEYS, 'voucherTaxMinor'] as const);
    const totals = Object.fromEntries(keys.map((k) => [k, of(a.totals[k] ?? 0, b.totals[k] ?? 0)])) as Record<keyof PayslipTotals, number>;
    const at = (from: PayAmounts, fund: FundAmount['fund'], key: (typeof FUND_KEYS)[number]) =>
        from.funds.filter((f) => f.fund === fund).reduce((n, f) => n + f[key], 0);
    const funds = PAYROLL_FUNDS.filter((fund) => [...a.funds, ...b.funds].some((f) => f.fund === fund)).map((fund) => ({
        fund,
        baseMinor: of(at(a, fund, 'baseMinor'), at(b, fund, 'baseMinor')),
        employerMinor: of(at(a, fund, 'employerMinor'), at(b, fund, 'employerMinor')),
        employeeMinor: of(at(a, fund, 'employeeMinor'), at(b, fund, 'employeeMinor')),
    }));
    return { totals, funds };
}

/** Amounts added up, funds in their fixed order. Nothing adds up to zero. */
export function sumPayAmounts(all: readonly PayAmounts[]): PayAmounts {
    return all.reduce<PayAmounts>((n, x) => combine(n, x, (a, b) => a + b), { totals: ZERO_TOTALS, funds: [] });
}

/** What an approved correction added to its month. */
export function amountsOfDelta(delta: PayslipDelta): PayAmounts {
    return { totals: delta.difference, funds: delta.funds };
}

/**
 * The difference between a month as it is now and everything approved for it.
 * `restated` is null for somebody the month no longer pays at all, and
 * `approved` is empty for somebody no approved run has paid.
 */
export function payslipDelta(restated: Pick<PayslipFigures, 'totals' | 'funds'> | null, approved: readonly PayAmounts[]): PayslipDelta {
    const previous = sumPayAmounts(approved);
    const difference = combine(restated ?? { totals: ZERO_TOTALS, funds: [] }, previous, (a, b) => a - b);
    return { previous: previous.totals, difference: difference.totals, funds: difference.funds };
}

/** Whether a correction changes no figure at all. */
export function isZeroDelta(delta: PayslipDelta): boolean {
    return TOTAL_KEYS.every((k) => delta.difference[k] === 0) && (delta.difference.voucherTaxMinor ?? 0) === 0 && delta.funds.every((f) => FUND_KEYS.every((k) => f[k] === 0));
}
