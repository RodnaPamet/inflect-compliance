/**
 * January 2027 (Inflect Business P29): the year's own figures, thirteen
 * payslips worked out by hand, and the promise that December 2026 is still
 * worked out as December 2026 was.
 *
 * THE EXPECTED FIGURES WERE NOT TAKEN FROM THE ENGINE. They were worked out
 * separately, from the law's figures alone, before this file was written; the
 * working is in the implementation note of P29. An accountant's own program has
 * still to be compared with them.
 */
import { addCalendarDays, isWorkingDay } from '@/lib/working-days';
import { ACCIDENT_BP_2027, activityDivision } from '@/lib/erp/payroll/accident-rates';
import { contributionsDueOn, liabilityDay, liabilityDueOn, voucherTaxDueOn, type RunDates } from '@/lib/erp/payroll/deadlines';
import { amountsOfDelta, isZeroDelta, payslipDelta, sumPayAmounts } from '@/lib/erp/payroll/delta';
import { calculatePayslip, zeroPayslip } from '@/lib/erp/payroll/engine';
import { planPayrollJournal, runLiabilities } from '@/lib/erp/payroll/posting';
import { declarationSource, reconcilePayRun } from '@/lib/erp/payroll/reconcile';
import { childCountsIn, NO_RELIEFS, parseReliefFacts, reliefsForMonth, type ReliefFacts } from '@/lib/erp/payroll/reliefs';
import { payrollRulesetHash } from '@/lib/erp/payroll/ruleset-hash';
import { accidentRateOf, employerProfileProblems, PAYROLL_RULESETS, payrollEngineOf, rulesetByCode, rulesetForPeriod } from '@/lib/erp/payroll/rulesets';
import type { PayrollEmployerProfile, PayrollInput, PayslipFigures, StatedReliefs } from '@/lib/erp/payroll/types';
import { august, component, days, figuresOf, january, JANUARY, july, lineOf, outcomeOf, PROFILE, PROFILE_2027, rules, segment } from './fixtures';

const stated = (over: Partial<StatedReliefs> = {}): StatedReliefs => ({ statementId: 's1', children: 0, disabledChildren: 0, reducedCapacity: false, ...over });
const onSalary = (salaryMinor: number, over: Partial<PayrollInput> = {}, group = '2'): PayrollInput =>
    january({
        segments: [segment({ from: '2027-01-01', to: '2027-01-31', scheduledDays: 20, salaryMinor })],
        worker: { ...january().worker, occupationGroup: group },
        ...over,
    });
const pay = (input: PayrollInput) => figuresOf(input, PROFILE_2027);
const isolationOf = (input: PayrollInput, profile: PayrollEmployerProfile = PROFILE_2027) => {
    const outcome = outcomeOf(input, profile);
    return outcome.kind === 'ISOLATED' ? outcome.isolation : 'CALCULATED';
};

describe('the rule set of 2027', () => {
    const r = rules(JANUARY);

    it('holds the year\'s own figures, and covers the year', () => {
        expect([r.code, r.validFrom, r.validTo]).toEqual(['BG-2027-01-R2', '2027-01', '2027-12']);
        expect([r.minimumWageMinor, r.minimumHourlyMinor, r.maximumBaseMinor, r.selfInsuredMinimumMinor]).toEqual([66_000, 398, 240_000, 66_000]);
        expect(r.minimumNightPerHourMilli).toBe(99_000); // 0.15% of 660.00 is 0.99 an hour
        expect(r.childRelief).toEqual({ byChildrenMinor: [41_666, 83_333, 125_000], disabledChildMinor: 100_000 });
        expect([r.reducedCapacityReliefMinor, r.foodVouchers]).toEqual([44_000, { untaxedMinor: 10_226, maximumMinor: 20_000, taxBp: 700 }]);
        expect(r.schedules).toEqual(rules('2026-08').schedules); // the rates did not change
        expect(rulesetForPeriod('2028-01')).toBeNull();
    });

    it('leaves both rule sets of 2026 exactly as they were reviewed', () => {
        // A review names these hashes. If one moves, a correction of 2026 asks for a new review.
        expect(payrollRulesetHash(rules('2026-07'))).toBe('d250a3aaaedc16b81e1e73008e0c492153c14f0012b60d80c82c3f4954bfaf7a');
        expect(payrollRulesetHash(rules('2026-12'))).toBe('1c2110ea384ac4c178dbb93c15e67c322ea6638defb2c1208087f5b80260b342');
        expect(PAYROLL_RULESETS.map(payrollEngineOf)).toEqual(['payroll-engine/1', 'payroll-engine/1', 'payroll-engine/3']);
    });

    it('keeps the first reading of 2027 under its own name, and no month asks for it', () => {
        const first = rulesetByCode('BG-2027-01');
        expect(first && [payrollRulesetHash(first), payrollEngineOf(first)]).toEqual(['9ea662abd79dee0452551009c615598bd54cff28110652a75a58f748dda14df1', 'payroll-engine/2']);
        expect(PAYROLL_RULESETS.some((set) => set.code === 'BG-2027-01')).toBe(false);
        expect([r.minimumOvertimeBp, r.minimumRestDayOvertimeBp, r.minimumHolidayBp, first?.minimumRestDayOvertimeBp]).toEqual([5_000, 7_500, 10_000, undefined]);
    });

    it('gives each division of the activity classification one rate', () => {
        expect(Object.keys(ACCIDENT_BP_2027)).toHaveLength(87);
        expect([...new Set(Object.values(ACCIDENT_BP_2027))].sort((a, b) => a - b)).toEqual([40, 50, 70, 90, 110]);
        // Read one by one in the State Gazette: programming, head offices, construction, food
        expect(['62', '70', '41', '10'].map((d) => ACCIDENT_BP_2027[d])).toEqual([40, 50, 110, 90]);
        expect([activityDivision('62.10'), activityDivision('6210'), activityDivision('621'), activityDivision('J62')]).toEqual(['62', '62', null, null]);
    });

    it('holds an employer to the classification, the rate of its activity and the new minimums', () => {
        const problems = (over: Partial<PayrollEmployerProfile>) => employerProfileProblems({ ...PROFILE_2027, ...over }, r);
        expect(problems({})).toEqual([]);
        expect(problems({ economicActivityCode: '62' })).toEqual(['ACTIVITY_CODE_NOT_KID_2025']);
        expect(problems({ economicActivityCode: '45.11' })).toEqual(['ACTIVITY_CODE_NOT_KID_2025']); // a division КИД-2025 no longer has
        expect(problems({ workAccidentBp: 50 })).toEqual(['WORK_ACCIDENT_RATE_NOT_OF_ACTIVITY']);
        expect(problems({ workAccidentBp: 120 })).toEqual(['WORK_ACCIDENT_RATE_OUT_OF_RANGE']);
        // What was approved in 2026 does not carry into January by itself.
        expect(employerProfileProblems({ ...PROFILE, nightPerHourMilli: 93_030, occupationFloorsMinor: { '9': 62_020 } }, r)).toEqual(['WORK_ACCIDENT_RATE_NOT_OF_ACTIVITY', 'FLOOR_BELOW_MINIMUM_WAGE', 'NIGHT_BELOW_MINIMUM']);
        // 2026 lists no rate by activity, so nothing new is asked of it.
        expect(accidentRateOf('anything', rules('2026-08'))).toBeNull();
    });
});

/** gross, insurable, employee contributions, employer contributions, tax base, tax, voucher tax, net, cost: in cents, by hand. */
type Hand = readonly [number, number, number, number, number, number, number, number, number];
const handOf = ({ totals: t }: PayslipFigures): Hand => [
    t.cashGrossMinor, t.insurableBaseMinor, t.employeeContributionsMinor, t.employerContributionsMinor, t.taxBaseMinor, t.incomeTaxMinor, t.voucherTaxMinor ?? -1, t.netPayMinor, t.employerCostMinor,
];

const CASES: ReadonlyArray<readonly [string, PayrollInput, Hand]> = [
    ['a full month', onSalary(150_000), [150_000, 150_000, 20_670, 28_380, 129_330, 12_933, 0, 116_397, 178_380]],
    ['two children', onSalary(180_000, { reliefs: stated({ children: 2 }) }), [180_000, 180_000, 24_804, 34_056, 71_863, 7_186, 0, 148_010, 214_056]],
    [
        'a part month, from the 11th',
        onSalary(160_000, { segments: [segment({ from: '2027-01-11', to: '2027-01-31', scheduledDays: 15, salaryMinor: 160_000 })], time: { REGULAR: days(15) } }),
        [120_000, 120_000, 16_536, 22_704, 103_464, 10_346, 0, 93_118, 142_704],
    ],
    [
        'four days of sickness, two of them the employer\'s',
        onSalary(140_000, {
            segments: [segment({ from: '2027-01-01', to: '2027-01-31', scheduledDays: 20, absentDays: 4, salaryMinor: 140_000 })], time: { REGULAR: days(16), SICKNESS: days(4) },
            sickness: [{ absenceIds: ['a1'], onsetOn: '2027-01-12', employerDays: 2, fundDays: 2, onsetMonthDailyGrossMinor: null }],
        }),
        // 98.00 of it is the employer's sick pay, which is insured and not taxed: 1,120.00 less 167.85 is taxed.
        [121_800, 121_800, 16_785, 23_361, 95_215, 9_522, 0, 95_493, 145_161],
    ],
    [
        'five days of unpaid leave',
        onSalary(120_000, { segments: [segment({ from: '2027-01-01', to: '2027-01-31', scheduledDays: 20, absentDays: 5, salaryMinor: 120_000 })], time: { REGULAR: days(15), UNPAID_LEAVE: days(5) } }, '4'),
        [90_000, 90_000, 13_062, 17_028, 76_938, 7_694, 0, 69_244, 107_028],
    ],
    ['three children, one with a disability: more relief than there is to tax', onSalary(200_000, { reliefs: stated({ children: 3, disabledChildren: 1 }) }), [200_000, 200_000, 27_560, 37_840, 0, 0, 0, 172_440, 237_840]],
    ['200.00 of food vouchers', onSalary(150_000, { components: [component('FOOD_VOUCHER', 20_000)] }), [150_000, 150_000, 20_670, 28_380, 129_330, 12_933, 684, 115_713, 178_380]],
    ['forty hours of night work', onSalary(110_000, { time: { REGULAR: days(20), NIGHT: { days: 0, minutes: 2_400 } } }, '4'), [113_960, 113_960, 15_704, 21_561, 98_256, 9_826, 0, 88_430, 135_521]],
    ['pay above the ceiling', onSalary(350_000, {}, '1'), [350_000, 240_000, 33_072, 45_408, 316_928, 31_693, 0, 285_235, 395_408]],
    ['the minimum wage itself', onSalary(66_000, {}, '9'), [66_000, 66_000, 9_095, 12_487, 56_905, 5_691, 0, 51_214, 78_487]],
    ['a reduced working capacity and one child', onSalary(130_000, { reliefs: stated({ children: 1, reducedCapacity: true }) }, '4'), [130_000, 130_000, 17_914, 24_596, 26_420, 2_642, 0, 109_444, 154_596]],
    [
        'born before 1960, with vouchers up to the untaxed amount',
        onSalary(125_000, { components: [component('FOOD_VOUCHER', 10_226)], worker: { ...january().worker, cohort: 'BORN_BEFORE_1960' } }, '4'),
        [125_000, 125_000, 17_225, 23_650, 107_775, 10_778, 0, 96_997, 148_650],
    ],
    [
        'half days',
        onSalary(40_000, { segments: [segment({ from: '2027-01-01', to: '2027-01-31', scheduledDays: 20, salaryMinor: 40_000, dailyMinutes: 240 })], time: { REGULAR: days(20, 240) } }, '4'),
        [40_000, 40_000, 5_512, 7_568, 34_488, 3_449, 0, 31_039, 47_568],
    ],
];

describe('January 2027 by hand', () => {
    it.each(CASES)('%s', (_name, input, hand) => {
        expect(handOf(pay(input))).toEqual(hand);
    });

    it('runs, books and declares them together, and no cent is lost', () => {
        const slips = CASES.map(([, input], at) => ({ employmentId: `e${String(at).padStart(2, '0')}`, ...pay(input) }));
        const run = sumPayAmounts(slips);
        const dates = { periodCode: JANUARY, withholdingOn: '2027-01-29' };
        const liabilities = runLiabilities(run);
        const declarations = declarationSource(slips, run, dates);
        const checked = reconcilePayRun({ slips, run, liabilities, journal: planPayrollJournal(run, JANUARY), declarations, ...dates });
        expect(checked.checks.filter((c) => !c.ok)).toEqual([]);
        const sum = (at: number) => CASES.reduce((n, [, , hand]) => n + hand[at], 0);
        const owed = Object.fromEntries(liabilities.map((l) => [l.liability, l.amountMinor]));
        expect([owed.NET_PAY, owed.INCOME_TAX, owed.VOUCHER_TAX]).toEqual([sum(7), sum(5), sum(6)]);
        expect(owed.STATE_INSURANCE + owed.SUPPLEMENTARY_PENSION + owed.HEALTH_INSURANCE).toBe(sum(2) + sum(3));
        // Declarations 1 and 6 of January: every contribution and the tax on wages, and never the tax on vouchers.
        expect(declarations.d6.map((x) => x.liability)).toEqual(['INCOME_TAX', 'STATE_INSURANCE', 'SUPPLEMENTARY_PENSION', 'PROFESSIONAL_PENSION', 'HEALTH_INSURANCE']);
        expect(declarations.d6.reduce((n, x) => n + x.amountMinor, 0)).toBe(sum(2) + sum(3) + sum(5));
        expect(planPayrollJournal(run, JANUARY).find((l) => l.role === 'VOUCHER_TAX')).toMatchObject({ creditMinor: 684, debitMinor: 0 });
    });
});

describe('sick pay', () => {
    const sick = (over: Partial<PayrollInput['sickness'][number]>, time = { REGULAR: days(18), SICKNESS: days(2) }) =>
        pay(onSalary(140_000, {
            segments: [segment({ from: '2027-01-01', to: '2027-01-31', scheduledDays: 20, absentDays: 2, salaryMinor: 140_000 })], time,
            sickness: [{ absenceIds: ['a1'], onsetOn: '2027-01-12', employerDays: 2, fundDays: 0, onsetMonthDailyGrossMinor: null, ...over }],
        }));

    it('is never measured by less than the agreed day, and carries contributions like other pay', () => {
        // Begun in December, on an average day of 50.00 where 66.67 was agreed: 70% of 66.67 (1,400.00 over 21 days), twice
        const f = sick({ onsetOn: '2026-12-31', onsetMonthDailyGrossMinor: 5_000, onsetMonthAgreed: { monthlyMinor: 140_000, scheduledDays: 21 } });
        expect(lineOf(f, 'sick-pay:2026-12-31')).toBe(9_333);
        expect(f.totals.insurableBaseMinor).toBe(126_000 + 9_333);
        const health = f.funds.find((x) => x.fund === 'HEALTH');
        expect([health?.employerMinor, health?.employeeMinor]).toEqual([6_496, 4_331]); // 4.8% and 3.2% of 1,353.33
    });
    it('uses the average day where it is higher', () => {
        const f = sick({ onsetOn: '2026-12-31', onsetMonthDailyGrossMinor: 9_000, onsetMonthAgreed: { monthlyMinor: 140_000, scheduledDays: 21 } });
        expect(lineOf(f, 'sick-pay:2026-12-31')).toBe(12_600);
    });
    it('puts the year\'s own health bases on a whole month with the fund, and on a month of unpaid leave', () => {
        const away = (code: string) => onSalary(140_000, { segments: [segment({ from: '2027-01-01', to: '2027-01-31', scheduledDays: 20, absentDays: 20, salaryMinor: 140_000 })], time: { [code]: days(20) } });
        const ill = pay({ ...away('SICKNESS'), sickness: [{ absenceIds: ['a1'], onsetOn: '2026-12-01', employerDays: 0, fundDays: 20, onsetMonthDailyGrossMinor: 7_000 }] });
        expect([lineOf(ill, 'sickness-health-base'), lineOf(ill, 'employer:HEALTH:sickness')]).toEqual([66_000, 3_168]);
        const unpaid = calculatePayslip(away('UNPAID_LEAVE'), rules(JANUARY), PROFILE_2027, { netMayBeNegative: true });
        expect(unpaid.kind === 'CALCULATED' && [lineOf(unpaid.figures, 'unpaid-leave-health-base'), lineOf(unpaid.figures, 'employee:HEALTH:unpaid-leave')]).toEqual([33_000, 2_640]);
    });
});

describe('what January does not work out', () => {
    const vouchers = (minor: number) => [component('FOOD_VOUCHER', minor)];
    it('leaves each case out by its own name', () => {
        expect(isolationOf(onSalary(65_999, {}, '9'))).toBe('PAY_BELOW_MINIMUM');
        expect(isolationOf(onSalary(65_999, { components: [component('PERMANENT_ALLOWANCE', 50_000)] }, '9'))).toBe('PAY_BELOW_MINIMUM'); // the minimum is of the basic pay
        const half = (salaryMinor: number) => onSalary(salaryMinor, { segments: [segment({ from: '2027-01-01', to: '2027-01-31', scheduledDays: 20, salaryMinor, dailyMinutes: 240 })], time: { REGULAR: days(20, 240) } }, '9');
        expect([isolationOf(half(33_000)), isolationOf(half(32_999))]).toEqual(['CALCULATED', 'PAY_BELOW_MINIMUM']);
        expect(isolationOf(onSalary(150_000, { components: vouchers(20_001) }))).toBe('FOOD_VOUCHERS_ABOVE_LIMIT');
        expect(isolationOf(onSalary(150_000, { components: [component('FOOD_VOUCHER', 15_000, 'a'), component('FOOD_VOUCHER', 5_001, 'b')] }))).toBe('FOOD_VOUCHERS_ABOVE_LIMIT');
        const twice = { secondEmployment: true, components: [component('INSURABLE_ELSEWHERE', 10_000)] };
        expect(isolationOf(onSalary(150_000, twice))).toBe('CALCULATED');
        expect(isolationOf(onSalary(150_000, { ...twice, reliefs: stated({ children: 1 }) }))).toBe('SECOND_EMPLOYMENT_RELIEFS');
        expect(isolationOf(onSalary(150_000, { ...twice, components: [...twice.components, ...vouchers(100)] }))).toBe('SECOND_EMPLOYMENT_RELIEFS');
        expect(isolationOf(onSalary(150_000, { ...twice, reliefs: stated() }))).toBe('CALCULATED'); // stated that there is none
    });
    it('refuses reliefs that do not add up, and an input of the other calculation', () => {
        for (const reliefs of [undefined, stated({ children: 1, disabledChildren: 2 }), stated({ children: -1 }), stated({ children: 1.5 }), stated({ statementId: '' })]) {
            expect(isolationOf(onSalary(150_000, { reliefs }))).toBe('INPUT_INVALID');
        }
        expect(isolationOf(onSalary(150_000, { engine: 'payroll-engine/1' }))).toBe('INPUT_INVALID');
    });
    it('says when a relief was typed beside the stated ones, and takes both', () => {
        const f = pay(onSalary(180_000, { reliefs: stated({ children: 1 }), components: [component('TAX_RELIEF', 5_000)] }));
        expect(f.notices).toContain('RELIEF_TYPED_AND_STATED');
        expect(f.totals.taxBaseMinor).toBe(180_000 - 24_804 - 5_000 - 41_666);
        expect(pay(onSalary(180_000, { components: [component('TAX_RELIEF', 5_000)] })).notices).not.toContain('RELIEF_TYPED_AND_STATED');
    });
    it('takes the reduced capacity first, and the children from what is left', () => {
        const f = pay(onSalary(70_000, { reliefs: stated({ children: 1, reducedCapacity: true }) }, '9'));
        // 700.00 less 96.46 is 603.54: 440.00, then the 163.54 that is left of 416.66
        expect([lineOf(f, 'relief:capacity'), lineOf(f, 'relief:children'), f.totals.taxBaseMinor, f.totals.incomeTaxMinor]).toEqual([44_000, 16_354, 0, 0]);
    });
});

// ─── A new rate never rewrites an old month ───────────────────────────────

describe('December 2026 after January 2027', () => {
    // 23 week days, less 24 and 25 December and the 28th, which carries the holiday of Saturday the 26th.
    const DECEMBER_DAYS = 20;
    const december = (over: Partial<PayrollInput> = {}) => august({
        periodCode: '2026-12', monthScheduledDays: DECEMBER_DAYS, segments: [segment({ from: '2026-12-01', to: '2026-12-31', scheduledDays: DECEMBER_DAYS, salaryMinor: 250_000 })],
        time: { REGULAR: days(DECEMBER_DAYS) }, ...over,
    });

    it('counts the month as the calendar does', () => {
        let n = 0;
        for (let d = '2026-12-01'; d <= '2026-12-31'; d = addCalendarDays(d, 1)) if (isWorkingDay(d)) n += 1;
        expect(n).toBe(DECEMBER_DAYS);
    });

    it('corrects December with December\'s ceiling, rates and calculation', () => {
        const paid = figuresOf(december());
        expect([paid.engine, paid.rulesetCode, paid.totals.insurableBaseMinor]).toEqual(['payroll-engine/1', 'BG-2026-08', 230_000]);
        // By hand: 8.38%, 2.2% and 3.2% of 2,300.00 are 192.74, 50.60 and 73.60; 10% of the 2,183.06 left of 2,500.00 is 218.31
        expect([paid.totals.employeeContributionsMinor, paid.totals.incomeTaxMinor, paid.totals.netPayMinor]).toEqual([31_694, 21_831, 196_475]);
        // In February 2027 a bonus of 100.00 turns up for December. Above the ceiling of 2026, so no contribution moves.
        const restated = figuresOf(december({ components: [component('BONUS', 10_000)] }));
        const delta = payslipDelta(restated, [{ totals: paid.totals, funds: paid.funds }]);
        expect([restated.engine, restated.rulesetCode]).toEqual(['payroll-engine/1', 'BG-2026-08']);
        expect(delta.difference).toEqual({
            cashGrossMinor: 10_000, benefitsInKindMinor: 0, insurableBaseMinor: 0, employeeContributionsMinor: 0, employerContributionsMinor: 0,
            taxBaseMinor: 10_000, incomeTaxMinor: 1_000, netDeductionsMinor: 0, netPayMinor: 9_000, employerCostMinor: 10_000,
        });
        // Under January's ceiling it would have: the year's rule is what keeps it out.
        expect(restated.totals.insurableBaseMinor).toBeLessThan(rules(JANUARY).maximumBaseMinor);
    });

    it('says nothing new in an old payslip, so what was approved still verifies', () => {
        const paid = figuresOf(december());
        expect(Object.keys(paid.totals)).not.toContain('voucherTaxMinor');
        expect(Object.keys(payslipDelta(paid, []).difference)).not.toContain('voucherTaxMinor');
        expect(runLiabilities(paid).map((l) => l.liability)).not.toContain('VOUCHER_TAX');
        expect(Object.keys(zeroPayslip(july(), rules('2026-07')).totals)).not.toContain('voucherTaxMinor');
        expect(zeroPayslip(january(), rules(JANUARY)).totals.voucherTaxMinor).toBe(0);
    });

    it('takes nothing of 2027 into it: no vouchers, no stated reliefs, no minimum-wage check', () => {
        expect(isolationOf(december({ components: [component('FOOD_VOUCHER', 5_000)] }), PROFILE)).toBe('COMPONENT_NOT_IN_RULES');
        expect(isolationOf(december({ reliefs: stated({ children: 1 }) }), PROFILE)).toBe('INPUT_INVALID');
        const low = december({ segments: [segment({ from: '2026-12-01', to: '2026-12-31', scheduledDays: DECEMBER_DAYS, salaryMinor: 50_000 })] });
        expect(isolationOf(low, PROFILE)).toBe('CALCULATED');
    });
});

describe('a child\'s birth day changed for January', () => {
    const facts = (bornOn: string): ReliefFacts => ({ children: [{ bornOn: '2020-05-04', disabled: false }, { bornOn, disabled: false }], reducedCapacity: null });
    const on = (f: ReliefFacts) => pay(onSalary(180_000, { reliefs: reliefsForMonth(f, JANUARY, 's') }));

    it('changes January by exactly the relief of one child, and December by nothing', () => {
        // Typed as 5 January; the birth certificate says 5 February.
        const before = on(facts('2027-01-05'));
        const after = on(facts('2027-02-05'));
        const delta = payslipDelta(after, [{ totals: before.totals, funds: before.funds }]);
        // By hand: 833.33 less 416.66 is 416.67 more to tax, 10% of 1,135.30 less 10% of 718.63 is 41.67
        expect([before.totals.taxBaseMinor, before.totals.incomeTaxMinor, after.totals.taxBaseMinor, after.totals.incomeTaxMinor]).toEqual([71_863, 7_186, 113_530, 11_353]);
        expect([delta.difference.taxBaseMinor, delta.difference.incomeTaxMinor, delta.difference.netPayMinor, delta.difference.employerCostMinor]).toEqual([41_667, 4_167, -4_167, 0]);
        // A change that moves no month is no correction.
        const same = on(facts('2027-01-06'));
        expect(isZeroDelta(payslipDelta(same, [{ totals: before.totals, funds: before.funds }]))).toBe(true);
    });

    it('counts a child from the month of birth to the end of the year they turn 18', () => {
        expect([childCountsIn('2027-01-31', '2027-01'), childCountsIn('2027-02-01', '2027-01')]).toEqual([true, false]);
        expect([childCountsIn('2009-01-01', '2027-12'), childCountsIn('2008-12-31', '2027-01')]).toEqual([true, false]);
    });

    it('counts a disabled child twice, once as a child, and a decision to its last month', () => {
        const f: ReliefFacts = { children: [{ bornOn: '2020-05-04', disabled: true }, { bornOn: '2008-05-04', disabled: true }], reducedCapacity: { throughPeriod: '2027-03' } };
        expect(reliefsForMonth(f, '2027-03', 's')).toEqual({ statementId: 's', children: 1, disabledChildren: 1, reducedCapacity: true });
        expect(reliefsForMonth(f, '2027-04', 's').reducedCapacity).toBe(false);
        expect(reliefsForMonth({ ...f, reducedCapacity: { throughPeriod: null } }, '2027-12', 's').reducedCapacity).toBe(true);
        expect(reliefsForMonth(NO_RELIEFS, JANUARY, 's')).toEqual(stated({ statementId: 's' }));
    });

    it('reads stored facts back strictly', () => {
        const f: ReliefFacts = { children: [{ bornOn: '2020-05-04', disabled: true }], reducedCapacity: { throughPeriod: '2027-03' } };
        expect(parseReliefFacts(JSON.stringify(f))).toEqual(f);
        expect(parseReliefFacts(JSON.stringify(NO_RELIEFS))).toEqual(NO_RELIEFS);
        for (const bad of ['', '[]', '{}', '{"children":[{"bornOn":"5 May","disabled":true}],"reducedCapacity":null}', '{"children":[{"bornOn":"2020-05-04"}],"reducedCapacity":null}', '{"children":[],"reducedCapacity":{"throughPeriod":"2027-13"}}', '{"children":[],"reducedCapacity":true}', '{"children":[null],"reducedCapacity":null}']) {
            expect(parseReliefFacts(bad)).toBeNull();
        }
    });
});

describe('a correction of vouchers', () => {
    it('takes back the tax on vouchers that were not given, and books the other side', () => {
        const before = pay(onSalary(150_000, { components: [component('FOOD_VOUCHER', 20_000)] }));
        const after = pay(onSalary(150_000));
        const delta = payslipDelta(after, [{ totals: before.totals, funds: before.funds }]);
        expect([delta.difference.voucherTaxMinor, delta.difference.netPayMinor, delta.difference.benefitsInKindMinor]).toEqual([-684, 684, -20_000]);
        expect(isZeroDelta(delta)).toBe(false);
        const lines = planPayrollJournal(amountsOfDelta(delta), JANUARY);
        expect(lines.map((l) => [l.role, l.debitMinor, l.creditMinor])).toEqual([['NET_PAY', 0, 684], ['VOUCHER_TAX', 684, 0]]);
    });
});

describe('due days', () => {
    const run: RunDates = { runKind: 'REGULAR', periodCode: '2027-03', accrualOn: '2027-03-31', paymentOn: '2027-03-31', withholdingOn: '2027-03-31' };
    it('moves the end of a month off a day off, for the tax on vouchers', () => {
        expect(voucherTaxDueOn('2027-01')).toBe('2027-03-01'); // 28 February is a Sunday
        // 30 April 2027 is Good Friday; 1 May is carried to 4 May after Easter Monday
        expect(liabilityDueOn('VOUCHER_TAX', run)).toBe('2027-05-05');
        expect(voucherTaxDueOn('2027-05')).toBe('2027-06-30');
        // A correction follows the month it is accrued in.
        expect(liabilityDueOn('VOUCHER_TAX', { ...run, runKind: 'DELTA', accrualOn: '2027-05-10' })).toBe('2027-06-30');
    });
    it('keeps the 25th on a day off, and says until when it probably counts', () => {
        expect(contributionsDueOn('2027-03')).toBe('2027-04-25');
        for (const l of ['INCOME_TAX', 'STATE_INSURANCE', 'SUPPLEMENTARY_PENSION', 'PROFESSIONAL_PENSION', 'HEALTH_INSURANCE'] as const) {
            expect(liabilityDay(l, run)).toEqual({ dueOn: '2027-04-25', possiblyUntil: '2027-04-26' });
        }
        // 25 December 2027 is a Saturday, and the 27th and 28th are the holidays' carried days
        expect(liabilityDay('STATE_INSURANCE', { ...run, periodCode: '2027-11' })).toEqual({ dueOn: '2027-12-25', possiblyUntil: '2027-12-29' });
        expect(liabilityDay('STATE_INSURANCE', { ...run, periodCode: '2027-01' })).toEqual({ dueOn: '2027-02-25', possiblyUntil: null });
        expect([liabilityDay('NET_PAY', run), liabilityDay('NET_DEDUCTIONS', run), liabilityDay('VOUCHER_TAX', run)].map((d) => d.possiblyUntil)).toEqual([null, null, null]);
    });
});
