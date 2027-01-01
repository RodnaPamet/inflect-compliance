/**
 * The checks a pay run passes before it is approved (Inflect Business P23.3).
 * Pure.
 *
 * Each check compares two figures that were reached by different ways: every
 * payslip against itself, the payslips against the run's stored totals, the
 * totals against the liabilities and the journal, and the sources of НАП's
 * declarations 1 (per person) and 6 (per liability) against each other. One
 * cent anywhere fails. A run that paid nobody proves nothing, so it fails too.
 *
 * @module lib/erp/payroll/reconcile
 */
import { journalTotals } from '@/lib/erp/ledger';
import type { CalendarDay } from '@/lib/working-days';
import { monthOfDay } from './deadlines';
import { sumPayAmounts, type PayAmounts } from './delta';
import { liabilityOfFund, runLiabilities, type LiabilityAmount, type PayrollJournalLine } from './posting';
import { PAYROLL_FUNDS, PAYROLL_LIABILITIES, type FundAmount, type PayrollLiability, type PayslipTotals } from './types';

export interface PaySlipAmounts extends PayAmounts {
    readonly employmentId: string;
}

// ─── What the declarations are made from ─────────────────────────────────────

/** Declaration 1 is per insured person: base and funds by service month, tax by the month it was withheld. */
export interface D1Source {
    readonly employmentId: string;
    readonly serviceMonth: string;
    readonly withholdingMonth: string;
    readonly insurableBaseMinor: number;
    readonly funds: readonly FundAmount[];
    readonly taxBaseMinor: number;
    readonly incomeTaxMinor: number;
}

/** Declaration 6 is per liability: contributions for the service month, tax for the month it was withheld. */
export interface D6Source {
    readonly liability: PayrollLiability;
    readonly month: string;
    readonly amountMinor: number;
}

export interface DeclarationSource {
    readonly d1: readonly D1Source[];
    readonly d6: readonly D6Source[];
}

/**
 * Liabilities declarations 1 and 6 state. Net pay and private deductions are
 * nobody's declaration, and no source read says which one carries the tax on
 * food vouchers, so it is never put on these.
 */
const DECLARED: readonly PayrollLiability[] = PAYROLL_LIABILITIES.filter((l) => l !== 'NET_PAY' && l !== 'NET_DEDUCTIONS' && l !== 'VOUCHER_TAX');

/**
 * The source figures of declarations 1 and 6: the first from the payslips, the
 * second from the run's own totals. For a correction these are signed
 * differences, which a corrective declaration does not state as such.
 */
export function declarationSource(
    slips: readonly PaySlipAmounts[],
    run: PayAmounts,
    dates: { readonly periodCode: string; readonly withholdingOn: CalendarDay },
): DeclarationSource {
    const serviceMonth = dates.periodCode;
    const withholdingMonth = monthOfDay(dates.withholdingOn);
    return {
        d1: slips.map((s) => ({
            employmentId: s.employmentId,
            serviceMonth,
            withholdingMonth,
            insurableBaseMinor: s.totals.insurableBaseMinor,
            funds: s.funds,
            taxBaseMinor: s.totals.taxBaseMinor,
            incomeTaxMinor: s.totals.incomeTaxMinor,
        })),
        d6: runLiabilities(run)
            .filter((l) => DECLARED.includes(l.liability))
            .map((l) => ({ liability: l.liability, month: l.liability === 'INCOME_TAX' ? withholdingMonth : serviceMonth, amountMinor: l.amountMinor })),
    };
}

// ─── The checks ──────────────────────────────────────────────────────────────

export const PAYROLL_CHECKS = [
    'POPULATION_NOT_EMPTY',
    'ONE_PAYSLIP_EACH',
    'PAYSLIP_NET',
    'PAYSLIP_FUNDS',
    'PAYSLIP_COST',
    'RUN_TOTALS',
    'RUN_FUNDS',
    'RUN_NET',
    'EXPENSE_IS_LIABILITIES',
    'LIABILITIES',
    'JOURNAL_BALANCED',
    'JOURNAL_IS_LIABILITIES',
    'D1_TIES_D6',
    'DECLARATION_MONTHS',
] as const;
export type PayrollCheckCode = (typeof PAYROLL_CHECKS)[number];

export interface PayrollCheck {
    readonly code: PayrollCheckCode;
    readonly ok: boolean;
    /** Expected less found, in cents, where one figure says it; null otherwise. */
    readonly differenceMinor: number | null;
    /** The payslips that fail, for a check made on each. */
    readonly employmentIds: readonly string[];
}

export interface ReconcileInput {
    /** The calculated payslips, or a correction's differences. */
    readonly slips: readonly PaySlipAmounts[];
    /** The run's stored totals. */
    readonly run: PayAmounts;
    readonly liabilities: readonly LiabilityAmount[];
    readonly journal: readonly PayrollJournalLine[];
    readonly declarations: DeclarationSource;
    readonly periodCode: string;
    readonly withholdingOn: CalendarDay;
}

const add = (values: readonly number[]) => values.reduce((n, v) => n + v, 0);
const netGap = (t: PayslipTotals) => t.cashGrossMinor - t.employeeContributionsMinor - t.incomeTaxMinor - (t.voucherTaxMinor ?? 0) - t.netDeductionsMinor - t.netPayMinor;
const fundGap = (s: PayAmounts) =>
    Math.abs(add(s.funds.map((f) => f.employeeMinor)) - s.totals.employeeContributionsMinor) +
    Math.abs(add(s.funds.map((f) => f.employerMinor)) - s.totals.employerContributionsMinor);
const costGap = (t: PayslipTotals) => t.cashGrossMinor + t.employerContributionsMinor - t.employerCostMinor;

export function reconcilePayRun(input: ReconcileInput): { readonly ok: boolean; readonly checks: readonly PayrollCheck[] } {
    const { slips, run, liabilities, journal, declarations } = input;
    const checks: PayrollCheck[] = [];
    const check = (code: PayrollCheckCode, ok: boolean, differenceMinor: number | null = null, employmentIds: readonly string[] = []) =>
        checks.push({ code, ok, differenceMinor, employmentIds });
    const each = (code: PayrollCheckCode, gap: (s: PaySlipAmounts) => number) => {
        const failing = slips.filter((s) => gap(s) !== 0);
        check(code, slips.length > 0 && failing.length === 0, add(failing.map(gap)), failing.map((s) => s.employmentId));
    };

    check('POPULATION_NOT_EMPTY', slips.length > 0);
    check('ONE_PAYSLIP_EACH', new Set(slips.map((s) => s.employmentId)).size === slips.length);
    each('PAYSLIP_NET', (s) => netGap(s.totals));
    each('PAYSLIP_FUNDS', fundGap);
    each('PAYSLIP_COST', (s) => costGap(s.totals));

    const summed = sumPayAmounts(slips);
    const totalKeys = Object.keys(summed.totals) as (keyof PayslipTotals)[];
    check('RUN_TOTALS', totalKeys.every((k) => (summed.totals[k] ?? 0) === (run.totals[k] ?? 0)), summed.totals.employerCostMinor - run.totals.employerCostMinor);
    const fundOf = (from: PayAmounts, fund: FundAmount['fund']) => {
        const rows = from.funds.filter((f) => f.fund === fund);
        return [add(rows.map((f) => f.baseMinor)), add(rows.map((f) => f.employerMinor)), add(rows.map((f) => f.employeeMinor))];
    };
    const fundDifferences = PAYROLL_FUNDS.map((fund) => {
        const [a, b] = [fundOf(summed, fund), fundOf(run, fund)];
        return a.map((v, i) => Math.abs(v - b[i]));
    }).flat();
    check('RUN_FUNDS', fundDifferences.every((d) => d === 0), add(fundDifferences));
    check('RUN_NET', netGap(run.totals) === 0, netGap(run.totals));

    const owed = add(liabilities.map((l) => l.amountMinor));
    const expense = run.totals.cashGrossMinor + run.totals.employerContributionsMinor;
    check('EXPENSE_IS_LIABILITIES', expense === owed, expense - owed);
    const expected = runLiabilities(run);
    const stated = (l: PayrollLiability) => liabilities.filter((x) => x.liability === l);
    check(
        'LIABILITIES',
        liabilities.length === expected.length &&
            expected.every((e) => {
                const rows = stated(e.liability);
                return (
                    rows.length === 1 &&
                    rows[0].amountMinor === e.amountMinor &&
                    rows[0].employerMinor === e.employerMinor &&
                    rows[0].employeeMinor === e.employeeMinor
                );
            }),
        add(expected.map((e) => e.amountMinor)) - owed,
    );

    const posted = journalTotals(journal);
    const nothingOwed = expense === 0 && liabilities.every((l) => l.amountMinor === 0);
    check('JOURNAL_BALANCED', journal.length === 0 ? nothingOwed : posted.balanced, posted.debitMinor - posted.creditMinor);
    const credit = (role: PayrollJournalLine['role']) => add(journal.filter((l) => l.role === role).map((l) => l.creditMinor - l.debitMinor));
    const journalGaps = [
        ...PAYROLL_LIABILITIES.map((l) => add(stated(l).map((x) => x.amountMinor)) - credit(l)),
        run.totals.cashGrossMinor + credit('WAGES_EXPENSE'),
        run.totals.employerContributionsMinor + credit('EMPLOYER_CONTRIBUTIONS_EXPENSE'),
    ];
    check('JOURNAL_IS_LIABILITIES', journalGaps.every((g) => g === 0), add(journalGaps.map(Math.abs)));

    const perPerson = (l: PayrollLiability) =>
        l === 'INCOME_TAX'
            ? add(declarations.d1.map((p) => p.incomeTaxMinor))
            : add(declarations.d1.flatMap((p) => p.funds.filter((f) => liabilityOfFund(f.fund) === l).map((f) => f.employerMinor + f.employeeMinor)));
    const declarationGaps = [
        ...DECLARED.map((l) => perPerson(l) - add(declarations.d6.filter((x) => x.liability === l).map((x) => x.amountMinor))),
        add(declarations.d1.map((p) => p.insurableBaseMinor)) - run.totals.insurableBaseMinor,
        add(declarations.d1.map((p) => p.taxBaseMinor)) - run.totals.taxBaseMinor,
    ];
    const samePeople = declarations.d1.map((p) => p.employmentId).sort().join() === slips.map((s) => s.employmentId).sort().join();
    check('D1_TIES_D6', samePeople && declarationGaps.every((g) => g === 0), add(declarationGaps.map(Math.abs)));
    const withheldIn = monthOfDay(input.withholdingOn);
    check(
        'DECLARATION_MONTHS',
        declarations.d1.every((p) => p.serviceMonth === input.periodCode && p.withholdingMonth === withheldIn) &&
            declarations.d6.every((x) => x.month === (x.liability === 'INCOME_TAX' ? withheldIn : input.periodCode)),
    );
    return { ok: checks.every((c) => c.ok), checks };
}
