/**
 * What a correction makes of one frozen month (Inflect Business P23), worked
 * out by hand in euro and asserted in cents, and the keyed hashes a run is
 * compared by.
 */
import { PROFILE, august, component, days, july, rules, segment } from './fixtures';
import { calculateSlip, correctionSlips, inputPartsOf, type RunSlip } from '@/app-layer/usecases/erp/hr/payroll/calculation';
import type { PayAmounts } from '@/lib/erp/payroll/delta';
import type { PayrollInput } from '@/lib/erp/payroll/types';

const workOut = (input: PayrollInput, approved: readonly PayAmounts[] | null) =>
    calculateSlip(input, { ruleset: rules(input.periodCode), profile: PROFILE }, approved);

/** What a regular August on 1,000.00 approved: net 775.98, cost 1,190.20. */
const paid = (() => {
    const { figures } = workOut(august(), null);
    if (!figures) throw new RangeError('August is not worked out');
    return figures;
})();
const change = (s: RunSlip): PayAmounts => {
    if (!s.delta) throw new RangeError('no delta');
    return { totals: s.delta.difference, funds: s.delta.funds };
};

/** All 21 working days of August on unpaid leave. */
const unpaid = august({
    segments: [segment({ from: '2026-08-01', to: '2026-08-31', scheduledDays: 21, absentDays: 21 })], time: { UNPAID_LEAVE: days(21) },
});
const gone = august({ segments: [], time: {} });

describe('a month of unpaid leave', () => {
    it('is a result below zero for somebody already paid', () => {
        // 137.80 of contributions and 86.22 of tax had left 775.98
        expect(paid.totals.netPayMinor).toBe(77_598);
        const s = workOut(unpaid, [paid]);
        // Health on half the minimum of 620.20: 310.10 x 8% = 24.808, all of it the employee's
        expect(s.figures?.totals).toMatchObject({ cashGrossMinor: 0, netPayMinor: -2_481, employeeContributionsMinor: 2_481, employerContributionsMinor: 0, employerCostMinor: 0 });
        // Back come 775.98 and the 24.81 owed; the employer's 1,190.20 goes to nothing
        expect(s.delta?.difference).toMatchObject({ netPayMinor: -80_079, employerCostMinor: -119_020, cashGrossMinor: -100_000 });
    });

    it('is left to a specialist in a first payslip, in a regular run or a correction', () => {
        expect(workOut(unpaid, null)).toMatchObject({ isolation: 'NET_NEGATIVE', figures: null, delta: null });
        expect(workOut(unpaid, [])).toMatchObject({ isolation: 'NET_NEGATIVE', figures: null, delta: null });
    });
});

describe('somebody no longer employed in the month', () => {
    it('is restated to nothing: everything approved comes back, to the cent and fund by fund', () => {
        const s = workOut(gone, [paid]);
        expect(s.isolation).toBeNull();
        expect(Object.values(s.figures?.totals ?? { none: 1 }).every((n) => n === 0)).toBe(true);
        expect(s.delta?.difference).toMatchObject({
            cashGrossMinor: -100_000, employeeContributionsMinor: -13_780, incomeTaxMinor: -8_622, netPayMinor: -77_598,
            employerContributionsMinor: -19_020, employerCostMinor: -119_020,
        });
        expect(new Set(s.delta?.funds)).toEqual(new Set(paid.funds.map((f) => ({ fund: f.fund, baseMinor: 0 - f.baseMinor, employerMinor: 0 - f.employerMinor, employeeMinor: 0 - f.employeeMinor }))));
    });

    it('needs no pay terms, and pays no component still in force', () => {
        const s = workOut({ ...gone, worker: { ...gone.worker, payTermsId: '', occupationGroup: '' }, components: [component('BONUS', 5_000)] }, [paid]);
        expect(s.figures?.totals.netPayMinor).toBe(0);
    });

    it('has nothing left to correct the second time', () => {
        const first = workOut(gone, [paid]);
        const second = workOut(gone, [paid, change(first)]);
        expect(correctionSlips([second], new Map([['e1', [paid, change(first)]]]))).toEqual({ changed: [], needsSpecialist: [] });
    });

    it('is still a gap for somebody never paid, or with time approved', () => {
        expect(workOut(gone, null).isolation).toBe('CONTRACT_NOT_IN_FORCE');
        expect(workOut(gone, []).isolation).toBe('CONTRACT_NOT_IN_FORCE');
        expect(workOut({ ...gone, time: { REGULAR: days(1) } }, [paid]).isolation).toBe('CONTRACT_NOT_IN_FORCE');
    });
});

describe('whom a correction holds', () => {
    it('is whoever changes, and whoever was paid and cannot be worked out now', () => {
        const as = (id: string, input: PayrollInput) => ({ ...input, employmentId: id });
        const approved = new Map([['same', [paid]], ['gone', [paid]], ['stuck', [paid]]]);
        const of = (id: string, input: PayrollInput) => workOut(as(id, input), approved.get(id) ?? []);
        const short = august({ time: { REGULAR: days(20) } });
        const held = correctionSlips([of('same', august()), of('gone', gone), of('stuck', short), of('new', august()), of('new-stuck', short)], approved);
        expect(held.changed.map((s) => s.employmentId)).toEqual(['gone', 'new']);
        expect(held.needsSpecialist.map((s) => [s.employmentId, s.isolation])).toEqual([['stuck', 'TIME_NOT_EXPLAINED']]);
    });
});

describe('the parts of an input', () => {
    const base = inputPartsOf(july());
    const changedIn = (over: Partial<PayrollInput>) => {
        const now = inputPartsOf(july(over));
        return (['time', 'contract', 'components'] as const).filter((k) => now[k] !== base[k]);
    };

    it('name what moved, and only that', () => {
        expect(changedIn({})).toEqual([]);
        expect(changedIn({ time: { REGULAR: days(22) } })).toEqual(['time']);
        expect(changedIn({ sickness: [{ absenceIds: ['a'], onsetOn: '2026-07-01', employerDays: 1, fundDays: 0, onsetMonthDailyGrossMinor: null }] })).toEqual(['time']);
        expect(changedIn({ segments: [segment({ salaryMinor: 100_001 })] })).toEqual(['contract']);
        expect(changedIn({ leaveDailyMinor: 1 })).toEqual(['contract']);
        expect(changedIn({ components: [component('BONUS', 1)] })).toEqual(['components']);
    });

    it('say nothing about a wage', () => {
        expect(JSON.stringify(base)).not.toContain('100000');
    });
});
