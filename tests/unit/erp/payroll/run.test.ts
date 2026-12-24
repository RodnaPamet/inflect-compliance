/**
 * Corrections, the journal and the checks of a run (Inflect Business P23.3).
 * Expected figures are worked out by hand in the comments.
 */
import { amountsOfDelta, isZeroDelta, payslipDelta, sumPayAmounts, type PayAmounts } from '@/lib/erp/payroll/delta';
import { PAYROLL_POSTING_ROLES, planPayrollJournal, runLiabilities } from '@/lib/erp/payroll/posting';
import { PAYROLL_CHECKS, declarationSource, reconcilePayRun, type PayrollCheckCode, type PaySlipAmounts, type ReconcileInput } from '@/lib/erp/payroll/reconcile';
import { august, component, days, figuresOf, july, segment } from './fixtures';

const byRole = (run: PayAmounts) => Object.fromEntries(planPayrollJournal(run, '2026-07').map((l) => [l.role, [l.debitMinor, l.creditMinor]]));

// 1,150.00 for the whole of July: 75.67 + 16.10 + 4.60 + 25.30 + 36.80 = 158.47 employee;
// 94.53 + 24.15 + 6.90 + 32.20 + 5.75 + 55.20 = 218.73 employer; 991.53 taxed 99.15; net 892.38
const whole = figuresOf(july({ segments: [segment({ salaryMinor: 115_000 })] }));
// The same with 5 days of unpaid leave: worked out in engine.test.ts, net 694.07
const absent = figuresOf(july({ segments: [segment({ salaryMinor: 115_000, absentDays: 5 })], time: { REGULAR: days(18), UNPAID_LEAVE: days(5) } }));

describe('the journal', () => {
    it('books 1,000.00 against what is owed, and balances', () => {
        // State insurance: 82.20 + 65.80 + 21.00 + 14.00 + 6.00 + 4.00 + 5.00 = 198.00
        expect(byRole(figuresOf(july()))).toEqual({
            WAGES_EXPENSE: [100_000, 0],
            EMPLOYER_CONTRIBUTIONS_EXPENSE: [19_020, 0],
            NET_PAY: [0, 77_598],
            INCOME_TAX: [0, 8_622],
            STATE_INSURANCE: [0, 19_800],
            SUPPLEMENTARY_PENSION: [0, 5_000],
            HEALTH_INSURANCE: [0, 8_000],
        });
    });

    it('leaves benefits in kind out and books deductions', () => {
        const roles = byRole(figuresOf(july({ components: [component('TAX_ONLY_BENEFIT', 5_000), component('NET_DEDUCTION', 10_000)] })));
        expect(roles.WAGES_EXPENSE).toEqual([100_000, 0]);
        expect(roles.NET_DEDUCTIONS).toEqual([0, 10_000]);
        // 1,000.00 + 50.00 - 137.80 = 912.20, taxed 91.22; net 1,000.00 - 137.80 - 91.22 - 100.00
        expect(roles.NET_PAY).toEqual([0, 67_098]);
    });

    it('names no person, count or payslip', () => {
        for (const l of planPayrollJournal(whole, '2026-07')) {
            expect(PAYROLL_POSTING_ROLES).toContain(l.role);
            expect(l.memo).toMatch(/^Payroll 2026-07: [a-z ]+$/);
        }
    });

    it('splits each liability into what the employer owes and what comes out of pay', () => {
        const owed = runLiabilities(figuresOf(july()));
        expect(owed.find((l) => l.liability === 'HEALTH_INSURANCE')).toEqual({ liability: 'HEALTH_INSURANCE', employerMinor: 4_800, employeeMinor: 3_200, amountMinor: 8_000 });
        expect(owed.reduce((n, l) => n + l.employeeMinor, 0)).toBe(100_000);
        expect(owed.reduce((n, l) => n + l.employerMinor, 0)).toBe(19_020);
    });
});

describe('a correction', () => {
    const down = payslipDelta(absent, [whole]);

    it('takes back only the difference', () => {
        expect(down.previous).toEqual(whole.totals);
        expect(down.difference).toMatchObject({
            cashGrossMinor: -25_000, // 900.00 - 1,150.00
            employeeContributionsMinor: -2_966, // 128.81 - 158.47
            employerContributionsMinor: -4_755, // 171.18 - 218.73
            incomeTaxMinor: -2_203, // 77.12 - 99.15
            netPayMinor: -19_831, // 694.07 - 892.38
        });
    });

    it('swaps the sides of its journal', () => {
        // State 178.20 - 227.70, universal pension 45.00 - 57.50, health 76.79 - 92.00
        expect(byRole(amountsOfDelta(down))).toEqual({
            WAGES_EXPENSE: [0, 25_000],
            EMPLOYER_CONTRIBUTIONS_EXPENSE: [0, 4_755],
            NET_PAY: [19_831, 0],
            INCOME_TAX: [2_203, 0],
            STATE_INSURANCE: [4_950, 0],
            SUPPLEMENTARY_PENSION: [1_250, 0],
            HEALTH_INSURANCE: [1_521, 0],
        });
    });

    it('counts every earlier correction, so nothing is paid twice', () => {
        const again = payslipDelta(absent, [whole, amountsOfDelta(down)]);
        expect(isZeroDelta(again)).toBe(true);
        expect(planPayrollJournal(amountsOfDelta(again), '2026-07')).toEqual([]);
        const back = payslipDelta(whole, [whole, amountsOfDelta(down)]);
        expect(back.difference.netPayMinor).toBe(19_831);
        expect(back.previous).toEqual(absent.totals);
    });

    it('is still zero for July after the rules changed in August', () => {
        const repeated = figuresOf(july({ segments: [segment({ salaryMinor: 115_000 })] }));
        expect(isZeroDelta(payslipDelta(repeated, [whole]))).toBe(true);
        // 2,500.00 differs only because August's ceiling is higher
        const high = { salaryMinor: 250_000 };
        const inJuly = figuresOf(july({ segments: [segment(high)] }));
        const inAugust = figuresOf(august({ segments: [segment({ ...high, from: '2026-08-01', to: '2026-08-31', scheduledDays: 21 })] }));
        expect(inAugust.totals.netPayMinor - inJuly.totals.netPayMinor).toBe(196_475 - 198_811);
    });

    it('pays somebody left out before from nothing, and takes back somebody paid by mistake', () => {
        const first = payslipDelta(whole, []);
        expect(first.difference).toEqual(whole.totals);
        expect(first.previous.netPayMinor).toBe(0);
        expect(payslipDelta(null, [whole]).difference.netPayMinor).toBe(-89_238);
    });

    it('sees a fund move even when no total does', () => {
        const older = figuresOf(july({ worker: { ...july().worker, cohort: 'BORN_BEFORE_1960' } }));
        const younger = figuresOf(july());
        const moved = payslipDelta(older, [younger]);
        expect(moved.difference.netPayMinor).toBe(0);
        expect(isZeroDelta(moved)).toBe(false);
        // 28.00 + 22.00 moves from the universal pension fund to the state
        expect(byRole(amountsOfDelta(moved))).toEqual({ STATE_INSURANCE: [0, 5_000], SUPPLEMENTARY_PENSION: [5_000, 0] });
    });
});

describe('the checks', () => {
    const slips: PaySlipAmounts[] = [
        { employmentId: 'e1', totals: whole.totals, funds: whole.funds },
        { employmentId: 'e2', totals: absent.totals, funds: absent.funds },
    ];
    const good = (of: readonly PaySlipAmounts[] = slips): ReconcileInput => {
        const run = sumPayAmounts(of);
        const dates = { periodCode: '2026-07', withholdingOn: '2026-08-05' };
        return { slips: of, run, liabilities: runLiabilities(run), journal: planPayrollJournal(run, '2026-07'), declarations: declarationSource(of, run, dates), ...dates };
    };
    const failing = (input: ReconcileInput) => reconcilePayRun(input).checks.filter((c) => !c.ok).map((c) => c.code);

    it('pass on a run that adds up', () => {
        const result = reconcilePayRun(good());
        expect(result.ok).toBe(true);
        expect(result.checks.map((c) => c.code)).toEqual([...PAYROLL_CHECKS]);
        expect(result.checks.every((c) => c.differenceMinor === null || c.differenceMinor === 0)).toBe(true);
    });

    it('pass on a correction, and on one whose money cancels out', () => {
        const delta = (id: string, d: ReturnType<typeof payslipDelta>) => ({ employmentId: id, ...amountsOfDelta(d) });
        expect(failing(good([delta('e1', payslipDelta(absent, [whole]))]))).toEqual([]);
        expect(failing(good([delta('e1', payslipDelta(absent, [whole])), delta('e2', payslipDelta(whole, [absent]))]))).toEqual([]);
    });

    it('separate the month worked from the month withheld in the declaration sources', () => {
        const { d1, d6 } = good().declarations;
        expect(d1.map((p) => [p.employmentId, p.serviceMonth, p.withholdingMonth])).toEqual([['e1', '2026-07', '2026-08'], ['e2', '2026-07', '2026-08']]);
        // Tax 99.15 + 77.12; state 227.70 + 178.20; universal pension 57.50 + 45.00; health 92.00 + 76.79
        expect(d6.filter((x) => x.amountMinor !== 0)).toEqual([
            { liability: 'INCOME_TAX', month: '2026-08', amountMinor: 17_627 },
            { liability: 'STATE_INSURANCE', month: '2026-07', amountMinor: 40_590 },
            { liability: 'SUPPLEMENTARY_PENSION', month: '2026-07', amountMinor: 10_250 },
            { liability: 'HEALTH_INSURANCE', month: '2026-07', amountMinor: 16_879 },
        ]);
    });

    it('fail on nobody at all', () => {
        expect(failing(good([]))).toContain('POPULATION_NOT_EMPTY');
        expect(reconcilePayRun(good([])).ok).toBe(false);
    });

    const g = good();
    const first = <T,>(list: readonly T[], change: (x: T) => T) => [change(list[0]), ...list.slice(1)];
    const cent: readonly [PayrollCheckCode, ReconcileInput][] = [
        ['ONE_PAYSLIP_EACH', { ...g, slips: [slips[0], { ...slips[1], employmentId: 'e1' }] }],
        ['PAYSLIP_NET', { ...g, slips: first(slips, (s) => ({ ...s, totals: { ...s.totals, netPayMinor: s.totals.netPayMinor + 1 } })) }],
        ['PAYSLIP_FUNDS', { ...g, slips: first(slips, (s) => ({ ...s, funds: first(s.funds, (f) => ({ ...f, employerMinor: f.employerMinor + 1 })) })) }],
        ['PAYSLIP_COST', { ...g, slips: first(slips, (s) => ({ ...s, totals: { ...s.totals, employerCostMinor: s.totals.employerCostMinor - 1 } })) }],
        ['RUN_TOTALS', { ...g, run: { ...g.run, totals: { ...g.run.totals, taxBaseMinor: g.run.totals.taxBaseMinor + 1 } } }],
        ['RUN_FUNDS', { ...g, run: { ...g.run, funds: first(g.run.funds, (f) => ({ ...f, employeeMinor: f.employeeMinor + 1 })) } }],
        ['RUN_NET', { ...g, run: { ...g.run, totals: { ...g.run.totals, incomeTaxMinor: g.run.totals.incomeTaxMinor + 1 } } }],
        ['EXPENSE_IS_LIABILITIES', { ...g, liabilities: first(g.liabilities, (l) => ({ ...l, amountMinor: l.amountMinor + 1 })) }],
        ['LIABILITIES', { ...g, liabilities: g.liabilities.slice(0, -1) }],
        ['JOURNAL_BALANCED', { ...g, journal: first(g.journal, (l) => ({ ...l, debitMinor: l.debitMinor + 1 })) }],
        ['JOURNAL_BALANCED', { ...g, journal: [] }],
        ['JOURNAL_IS_LIABILITIES', { ...g, journal: g.journal.map((l) => (l.role === 'INCOME_TAX' ? { ...l, role: 'HEALTH_INSURANCE' as const } : l)) }],
        ['D1_TIES_D6', { ...g, declarations: { ...g.declarations, d6: first(g.declarations.d6, (x) => ({ ...x, amountMinor: x.amountMinor + 1 })) } }],
        ['D1_TIES_D6', { ...g, declarations: { ...g.declarations, d1: first(g.declarations.d1, (x) => ({ ...x, insurableBaseMinor: x.insurableBaseMinor + 1 })) } }],
        ['D1_TIES_D6', { ...g, declarations: { ...g.declarations, d1: g.declarations.d1.slice(1) } }],
        ['DECLARATION_MONTHS', { ...g, withholdingOn: '2026-09-01' }],
    ];

    it.each(cent)('%s catches one cent, one line or one month', (code, input) => {
        expect(failing(input)).toContain(code);
        expect(reconcilePayRun(input).ok).toBe(false);
    });

    it('names whose payslip does not add up', () => {
        const check = reconcilePayRun(cent[1][1]).checks.find((c) => c.code === 'PAYSLIP_NET');
        expect(check).toEqual({ code: 'PAYSLIP_NET', ok: false, differenceMinor: -1, employmentIds: ['e1'] });
    });

    it('has a failing case for every check', () => {
        expect([...new Set(['POPULATION_NOT_EMPTY', ...cent.map(([code]) => code)])].sort()).toEqual([...PAYROLL_CHECKS].sort());
    });
});
