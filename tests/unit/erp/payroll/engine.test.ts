/**
 * Gross to net against cases worked out BY HAND (Inflect Business P23.2). The
 * arithmetic is in the comments, in euro; the assertions are in cents. No
 * expected figure was taken from the engine.
 *
 * Rates used throughout, category III born after 1959, employee / employer:
 * pensions 6.58% / 8.22%, sickness and maternity 1.40% / 2.10%, unemployment
 * 0.40% / 0.60%, universal pension 2.20% / 2.80%, health 3.20% / 4.80%, and
 * the employer's accident rate 0.50%.
 */
import { PAYSLIP_LINE_CODES, calculatePayslip } from '@/lib/erp/payroll/engine';
import { PAYROLL_ISOLATIONS, type PayrollInput, type PayrollIsolation, type SicknessEpisodeInput } from '@/lib/erp/payroll/types';
import { AUGUST, PROFILE, august, component, days, figuresOf, july, lineOf, outcomeOf, rules, segment, sides } from './fixtures';

const AUG = { from: '2026-08-01', to: '2026-08-31', scheduledDays: 21 } as const;

describe('a full month', () => {
    it('pays 1,000.00 as worked out by hand', () => {
        const f = figuresOf(july());
        // Employee 65.80 + 14.00 + 4.00 + 22.00 + 32.00 = 137.80
        // Employer 82.20 + 21.00 + 6.00 + 28.00 + 5.00 + 48.00 = 190.20
        expect(sides(f)).toEqual({
            PENSIONS: [8_220, 6_580],
            SICKNESS_MATERNITY: [2_100, 1_400],
            UNEMPLOYMENT: [600, 400],
            UNIVERSAL_PENSION: [2_800, 2_200],
            WORK_ACCIDENT: [500, 0],
            HEALTH: [4_800, 3_200],
        });
        expect(f.totals).toEqual({
            cashGrossMinor: 100_000,
            benefitsInKindMinor: 0,
            insurableBaseMinor: 100_000,
            employeeContributionsMinor: 13_780,
            employerContributionsMinor: 19_020,
            taxBaseMinor: 86_220, // 1,000.00 - 137.80
            incomeTaxMinor: 8_622,
            netDeductionsMinor: 0,
            netPayMinor: 77_598, // 1,000.00 - 137.80 - 86.22
            employerCostMinor: 119_020,
        });
        expect(f.rulesetCode).toBe('BG-2026-01');
        expect(f.notices).toEqual([]);
    });

    it('takes 100.00 of tax on a tax base of 1,000.00', () => {
        // 1,000.00 of pay outside insurance: a benefit taxed only adds the 137.80 back.
        const f = figuresOf(july({ components: [component('TAX_ONLY_BENEFIT', 13_780)] }));
        expect(f.totals.taxBaseMinor).toBe(100_000);
        expect(f.totals.incomeTaxMinor).toBe(10_000);
    });

    it('rounds state insurance once for each side, and divides the cents among its funds', () => {
        const f = figuresOf(july({ segments: [segment({ salaryMinor: 150_005 })] }));
        // Employer 1,500.05 x 10.92% = 163.80546, so 163.81. By fund 123.30411, 31.50105 and 9.00030 round to
        // 163.80. Of 163.81 the funds are 123.3075, 31.5019 and 9.0005: the cent over goes to pensions.
        // Employee 1,500.05 x 8.38% = 125.70419, so 125.70: 98.70 + 21.00 + 6.00, nothing over.
        const own = sides(f);
        expect([own.PENSIONS, own.SICKNESS_MATERNITY, own.UNEMPLOYMENT]).toEqual([[12_331, 9_870], [3_150, 2_100], [900, 600]]);
        // Work accident is a contribution of its own: 1,500.05 x 0.50% = 7.50025
        expect(own.WORK_ACCIDENT).toEqual([750, 0]);
        const operands = (key: string) => f.lines.find((l) => l.key === key)?.operands;
        expect(operands('employer:PENSIONS')).toEqual({ fund: 'PENSIONS', baseMinor: 150_005, rateBp: 822, togetherBp: 1_092, togetherMinor: 16_381 });
        // A fund whose cents are its own product says nothing of the others.
        expect(operands('employer:UNEMPLOYMENT')).toEqual({ fund: 'UNEMPLOYMENT', baseMinor: 150_005, rateBp: 60 });
    });

    it('caps 2,500.00 at 2,111.64 in July', () => {
        const f = figuresOf(july({ segments: [segment({ salaryMinor: 250_000 })] }));
        expect(f.totals.insurableBaseMinor).toBe(211_164);
        // 2,111.64 x 8.22% = 173.5768, x 6.58% = 138.9459, x 2.1% = 44.3444, x 1.4% = 29.5630,
        // x 0.6% = 12.6698, x 0.4% = 8.4466, x 2.8% = 59.1259, x 2.2% = 46.4561,
        // x 0.5% = 10.5582, x 4.8% = 101.3587, x 3.2% = 67.5725
        expect(sides(f)).toEqual({
            PENSIONS: [17_358, 13_895],
            SICKNESS_MATERNITY: [4_434, 2_956],
            UNEMPLOYMENT: [1_267, 845],
            UNIVERSAL_PENSION: [5_913, 4_646],
            WORK_ACCIDENT: [1_056, 0],
            HEALTH: [10_136, 6_757],
        });
        // 138.95 + 29.56 + 8.45 + 46.46 + 67.57 = 290.99
        expect(f.totals.employeeContributionsMinor).toBe(29_099);
        // 173.58 + 44.34 + 12.67 + 59.13 + 10.56 + 101.36 = 401.64
        expect(f.totals.employerContributionsMinor).toBe(40_164);
        // 2,500.00 - 290.99 = 2,209.01; tax 220.901; net 2,500.00 - 290.99 - 220.90
        expect(f.totals.incomeTaxMinor).toBe(22_090);
        expect(f.totals.netPayMinor).toBe(198_811);
        expect(f.totals.employerCostMinor).toBe(290_164);
    });

    it('caps the same pay at 2,300.00 in August: the month decides the rules', () => {
        const f = figuresOf(august({ segments: [segment({ ...AUG, salaryMinor: 250_000 })] }));
        expect(f.rulesetCode).toBe('BG-2026-08');
        expect(f.totals.insurableBaseMinor).toBe(230_000);
        // 151.34 + 32.20 + 9.20 + 50.60 + 73.60 = 316.94
        expect(f.totals.employeeContributionsMinor).toBe(31_694);
        // 189.06 + 48.30 + 13.80 + 64.40 + 11.50 + 110.40 = 437.46
        expect(f.totals.employerContributionsMinor).toBe(43_746);
        // 2,500.00 - 316.94 = 2,183.06; tax 218.306; net 2,500.00 - 316.94 - 218.31
        expect(f.totals.incomeTaxMinor).toBe(21_831);
        expect(f.totals.netPayMinor).toBe(196_475);
        expect(f.totals.employerCostMinor).toBe(293_746);
    });

    it('puts somebody born before 1960 wholly under the state pension', () => {
        const input = july();
        const f = figuresOf({ ...input, worker: { ...input.worker, cohort: 'BORN_BEFORE_1960' } });
        // 11.02% and 8.78% of 1,000.00; no universal pension fund
        expect(sides(f)).toEqual({
            PENSIONS: [11_020, 8_780],
            SICKNESS_MATERNITY: [2_100, 1_400],
            UNEMPLOYMENT: [600, 400],
            WORK_ACCIDENT: [500, 0],
            HEALTH: [4_800, 3_200],
        });
        expect(f.totals.netPayMinor).toBe(77_598);
    });
});

describe('the insurance base', () => {
    it('raises 700.00 to a floor of 1,200.00 and still taxes what was earned', () => {
        const input = july({ segments: [segment({ salaryMinor: 70_000 })] });
        const f = figuresOf({ ...input, worker: { ...input.worker, occupationGroup: '1' } });
        expect(f.totals.insurableBaseMinor).toBe(120_000);
        // 78.96 + 16.80 + 4.80 + 26.40 + 38.40 = 165.36
        expect(f.totals.employeeContributionsMinor).toBe(16_536);
        // 98.64 + 25.20 + 7.20 + 33.60 + 6.00 + 57.60 = 228.24
        expect(f.totals.employerContributionsMinor).toBe(22_824);
        // 700.00 - 165.36 = 534.64; tax 53.464; net 700.00 - 165.36 - 53.46
        expect(f.totals.incomeTaxMinor).toBe(5_346);
        expect(f.totals.netPayMinor).toBe(48_118);
        expect(f.notices).toEqual(['BASE_RAISED_TO_FLOOR']);
    });

    it('halves the floor for four hours a day', () => {
        const input = july({ segments: [segment({ salaryMinor: 45_000, dailyMinutes: 240 })], time: { REGULAR: days(23, 240) } });
        const f = figuresOf({ ...input, worker: { ...input.worker, occupationGroup: '1' } });
        expect(lineOf(f, 'salary')).toBe(45_000);
        expect(f.totals.insurableBaseMinor).toBe(60_000);
        // 39.48 + 8.40 + 2.40 + 13.20 + 19.20 = 82.68; 367.32; tax 36.732; net 450.00 - 82.68 - 36.73
        expect(f.totals.employeeContributionsMinor).toBe(8_268);
        expect(f.totals.netPayMinor).toBe(33_059);
    });

    it('leaves only the room another employer has not used, even under the floor', () => {
        // 2,111.64 - 1,611.64 = 500.00, and 500.00 is under the floor of 800.00
        const f = figuresOf(july({ components: [component('INSURABLE_ELSEWHERE', 161_164)] }));
        expect(f.totals.insurableBaseMinor).toBe(50_000);
        // 32.90 + 7.00 + 2.00 + 11.00 + 16.00 = 68.90; 931.10; tax 93.11; net 837.99
        expect(f.totals.employeeContributionsMinor).toBe(6_890);
        expect(f.totals.netPayMinor).toBe(83_799);
        expect(f.notices).toEqual([]);
    });

    it('takes nothing when another employer already reached the ceiling', () => {
        const f = figuresOf(july({ components: [component('INSURABLE_ELSEWHERE', 300_000)] }));
        expect(f.totals.insurableBaseMinor).toBe(0);
        expect(f.totals.employerContributionsMinor).toBe(0);
        expect(f.totals.netPayMinor).toBe(90_000); // 1,000.00 less 10%
    });
});

describe('two employments with one employer', () => {
    it('share one maximum once each says what the other insures', () => {
        const base = (salaryMinor: number, elsewhere: number) =>
            figuresOf(july({ secondEmployment: true, segments: [segment({ salaryMinor })], components: [component('INSURABLE_ELSEWHERE', elsewhere)] })).totals.insurableBaseMinor;
        // 1,500.00 is insured whole; of the other 1,000.00 only 2,111.64 - 1,500.00 = 611.64 is left
        expect([base(150_000, 61_164), base(100_000, 150_000)]).toEqual([150_000, 61_164]);
    });
});

describe('part of a month', () => {
    it('pays a hire on 13 July for its 15 days', () => {
        const f = figuresOf(july({ segments: [segment({ from: '2026-07-13', salaryMinor: 115_000, scheduledDays: 15 })], time: { REGULAR: days(15) } }));
        // 1,150.00 / 23 = 50.00 a day; floor 800.00 x 15 / 23 = 521.739
        expect(lineOf(f, 'salary')).toBe(75_000);
        expect(lineOf(f, 'floor')).toBe(52_174);
        // 49.35 + 10.50 + 3.00 + 16.50 + 24.00 = 103.35; 646.65; tax 64.665 rounds up
        expect(f.totals.employeeContributionsMinor).toBe(10_335);
        expect(f.totals.incomeTaxMinor).toBe(6_467);
        expect(f.totals.netPayMinor).toBe(58_198);
    });

    const amended = (over: Partial<PayrollInput> = {}) =>
        july({
            segments: [
                segment({ to: '2026-07-12', salaryMinor: 115_000, scheduledDays: 8 }),
                segment({ contractVersionId: 'v2', from: '2026-07-13', salaryMinor: 138_000, scheduledDays: 15 }),
            ],
            ...over,
        });

    it('pays each side of an amendment on 13 July at its own salary', () => {
        const f = figuresOf(amended());
        // 50.00 x 8 = 400.00 and 60.00 x 15 = 900.00
        expect([lineOf(f, 'salary:1'), lineOf(f, 'salary:2')]).toEqual([40_000, 90_000]);
        expect(f.totals.cashGrossMinor).toBe(130_000);
        // 85.54 + 18.20 + 5.20 + 28.60 + 41.60 = 179.14; 1,120.86; tax 112.086; net 1,008.77
        expect(f.totals.netPayMinor).toBe(100_877);
        expect(f.lines.filter((l) => l.code === 'SALARY').map((l) => l.sourceId)).toEqual(['v1', 'v2']);
    });

    it('takes an absence off the side it fell on', () => {
        const f = figuresOf(
            amended({
                segments: [
                    segment({ to: '2026-07-12', salaryMinor: 115_000, scheduledDays: 8, absentDays: 3 }),
                    segment({ contractVersionId: 'v2', from: '2026-07-13', salaryMinor: 138_000, scheduledDays: 15 }),
                ],
                time: { REGULAR: days(20), PAID_LEAVE: days(3) },
                leaveDailyMinor: 5_000,
                leaveBaseMonthDays: 23,
            }),
        );
        // 50.00 x 5, 60.00 x 15, and 3 days of leave at 50.00
        expect([lineOf(f, 'salary:1'), lineOf(f, 'salary:2'), lineOf(f, 'paid-leave')]).toEqual([25_000, 90_000, 15_000]);
    });

    it('uses the average hour for overtime in a month with an amendment, and says so', () => {
        const f = figuresOf(amended({ time: { REGULAR: days(23), OVERTIME: { minutes: 60, days: 0 } } }));
        // 1,300.00 / 184 hours = 7.06522; x 1.5 = 10.5978
        expect(lineOf(f, 'overtime')).toBe(1_060);
        expect(f.notices).toContain('SUPPLEMENT_HOURLY_AVERAGED');
    });

    it('says when amended days were not worked in full', () => {
        expect(figuresOf(amended({ time: { REGULAR: { days: 23, minutes: 23 * 480 - 60 } } })).notices).toContain('SEGMENT_MINUTES_DIFFER');
    });

    it('treats an amendment that changes neither pay nor hours as one contract', () => {
        const split = july({
            segments: [segment({ to: '2026-07-12', scheduledDays: 8 }), segment({ contractVersionId: 'v2', from: '2026-07-13', scheduledDays: 15 })],
        });
        expect(figuresOf(split)).toEqual(figuresOf(july()));
    });

    it('pays 18 days and charges health on 5 days of unpaid leave', () => {
        const f = figuresOf(
            july({ segments: [segment({ salaryMinor: 115_000, absentDays: 5 })], time: { REGULAR: days(18), UNPAID_LEAVE: days(5) } }),
        );
        expect(lineOf(f, 'salary')).toBe(90_000);
        expect(lineOf(f, 'floor')).toBe(62_609); // 800.00 x 18 / 23 = 626.087
        // Half of 550.66 x 5 / 23 = 59.854; x 8% of 59.85 = 4.788
        expect(lineOf(f, 'unpaid-leave-health-base')).toBe(5_985);
        expect(lineOf(f, 'employee:HEALTH:unpaid-leave')).toBe(479);
        // 59.22 + 12.60 + 3.60 + 19.80 + 28.80 = 124.02; + 4.79 = 128.81
        expect(f.totals.employeeContributionsMinor).toBe(12_881);
        // 73.98 + 18.90 + 5.40 + 25.20 + 4.50 + 43.20 = 171.18
        expect(f.totals.employerContributionsMinor).toBe(17_118);
        // 900.00 - 128.81 = 771.19; tax 77.119; net 900.00 - 128.81 - 77.12
        expect(f.totals.netPayMinor).toBe(69_407);
        expect(f.funds.find((x) => x.fund === 'HEALTH')).toEqual({ fund: 'HEALTH', baseMinor: 95_985, employerMinor: 4_320, employeeMinor: 3_359 });
    });

    it('settles 6 days of unused leave when the employment ends on 15 July', () => {
        const f = figuresOf(
            july({
                segments: [segment({ to: '2026-07-15', salaryMinor: 115_000, scheduledDays: 11 })],
                time: { REGULAR: days(11) },
                leaveDailyMinor: 5_200,
                leaveBaseMonthDays: 22,
                unusedLeaveDays: 6,
            }),
        );
        expect(lineOf(f, 'salary')).toBe(55_000);
        // 52.00 x 22 / 23 x 6 = 298.4348: taxed, never insured
        expect(lineOf(f, 'unused-leave')).toBe(29_843);
        expect(f.totals.insurableBaseMinor).toBe(55_000);
        // 36.19 + 7.70 + 2.20 + 12.10 + 17.60 = 75.79
        // 848.43 - 75.79 = 772.64; tax 77.264; net 848.43 - 75.79 - 77.26
        expect(f.totals.taxBaseMinor).toBe(77_264);
        expect(f.totals.netPayMinor).toBe(69_538);
        // 45.21 + 11.55 + 3.30 + 15.40 + 2.75 + 26.40 = 104.61
        expect(f.totals.employerCostMinor).toBe(95_304);
        expect(f.carry).toEqual({ dailyGrossMinor: 5_000, leaveDailyMinor: 5_000, leaveBaseMonthDays: 23 });
    });

    it('settles leave for somebody whose last day was a free one', () => {
        // Ended on Saturday 1 August: no time at all, 2 days owed at 50.00
        const f = figuresOf(
            august({
                segments: [segment({ from: '2026-08-01', to: '2026-08-01', scheduledDays: 0 })],
                time: {},
                leaveDailyMinor: 5_000,
                leaveBaseMonthDays: 21,
                unusedLeaveDays: 2,
            }),
        );
        expect(f.totals.netPayMinor).toBe(9_000); // 100.00 less 10%, nothing insured
        expect(f.totals.insurableBaseMinor).toBe(0);
    });
});

describe('paid leave and allowances', () => {
    const onLeave = { segments: [segment({ salaryMinor: 115_000, absentDays: 5 })], time: { REGULAR: days(18), PAID_LEAVE: days(5) } };

    it('makes up the whole agreed month when only this month gives a base', () => {
        const f = figuresOf(july({ ...onLeave, components: [component('PERMANENT_ALLOWANCE', 23_000)] }));
        // Salary 50.00 x 18, allowance 10.00 x 18, leave 5 x (1,380.00 / 23)
        expect(lineOf(f, 'salary')).toBe(90_000);
        expect(lineOf(f, 'component:permanent_allowance')).toBe(18_000);
        expect(lineOf(f, 'paid-leave')).toBe(30_000);
        expect(f.totals.cashGrossMinor).toBe(138_000);
        expect(f.notices).toEqual(['LEAVE_BASE_THIS_MONTH']);
        expect(f.carry.leaveDailyMinor).toBe(6_000); // 1,080.00 / 18
    });

    it("adjusts an earlier month's base by the working days of both months", () => {
        // June: 1,150.00 / 22 days = 52.27. In July 52.27 x 22 / 23 x 5 = 249.987
        const f = figuresOf(july({ ...onLeave, leaveDailyMinor: 5_227, leaveBaseMonthDays: 22 }));
        expect(lineOf(f, 'paid-leave')).toBe(24_999);
        expect(f.notices).toEqual([]);
    });

    it('says when a base came without its working days', () => {
        const f = figuresOf(july({ ...onLeave, leaveDailyMinor: 5_227 }));
        expect(lineOf(f, 'paid-leave')).toBe(26_135);
        expect(f.notices).toEqual(['LEAVE_BASE_NOT_ADJUSTED']);
    });

    it('hands on the base it was given after fewer than ten worked days', () => {
        const few = { segments: [segment({ absentDays: 14 })], time: { REGULAR: days(9), PAID_LEAVE: days(14) } };
        expect(figuresOf(july({ ...few, leaveDailyMinor: 4_400, leaveBaseMonthDays: 22 })).carry).toMatchObject({ leaveDailyMinor: 4_400, leaveBaseMonthDays: 22 });
        expect(figuresOf(july(few)).carry).toMatchObject({ leaveDailyMinor: null, leaveBaseMonthDays: null });
    });
});

describe('sickness', () => {
    const spell: SicknessEpisodeInput = { absenceIds: ['a1'], onsetOn: '2026-07-29', employerDays: 2, fundDays: 1, onsetMonthDailyGrossMinor: null };
    const sick = (over: Partial<PayrollInput> = {}) =>
        july({
            segments: [segment({ salaryMinor: 230_000, absentDays: 3 })],
            // 20 days of 7 h 12 min: 8,640 of 11,040 minutes, so 1,800.00 and 90.00 a day
            time: { REGULAR: { minutes: 8_640, days: 20 }, SICKNESS: days(3) },
            sickness: [spell],
            ...over,
        });

    it("pays 70.00 a day: 70% of the agreed 100.00 is more than 70% of the month's 90.00", () => {
        const f = figuresOf(sick());
        expect(lineOf(f, 'salary')).toBe(180_000);
        expect(f.lines.find((l) => l.key === 'sick-pay:2026-07-29')).toMatchObject({
            amountMinor: 14_000,
            operands: { days: 2, averageDailyMinor: 9_000, agreedDailyMinor: 10_000 },
        });
        expect(f.notices).toEqual(['SICK_PAY_RIGHT_NOT_CHECKED']);
        // The third day is the fund's: the employer owes 4.8% of 550.66 / 23 = 23.94, which is 1.149
        expect(lineOf(f, 'employer:HEALTH:sickness')).toBe(115);
        // Base 1,940.00: 127.652 + 27.16 + 7.76 + 42.68 + 62.08 = 267.33
        expect(f.totals.employeeContributionsMinor).toBe(26_733);
        // 159.468 + 40.74 + 11.64 + 54.32 + 9.70 + 93.12 = 368.99; + 1.15 = 370.14
        expect(f.totals.employerContributionsMinor).toBe(37_014);
        // 1,940.00 - 267.33 = 1,672.67; tax 167.267; net 1,505.40
        expect(f.totals.netPayMinor).toBe(150_540);
        // Floor over the 22 days with insured income: 800.00 x 22 / 23 = 765.217
        expect(lineOf(f, 'floor')).toBe(76_522);
        expect(f.carry.dailyGrossMinor).toBe(9_000);
    });

    it("uses the month's average when it is the higher", () => {
        // 2,000.00 + 8 h overtime at 12.50 x 1.5 = 150.00: 2,150.00 / 20 = 107.50; x 70% x 2 = 150.50
        const f = figuresOf(sick({ time: { REGULAR: days(20), OVERTIME: { minutes: 480, days: 0 }, SICKNESS: days(3) } }));
        expect(lineOf(f, 'sick-pay:2026-07-29')).toBe(15_050);
    });

    const inAugust = (over: Partial<typeof spell> & { days: number }) => {
        const { days: n, ...rest } = over;
        return august({
            segments: [segment({ ...AUG, salaryMinor: 210_000, absentDays: n })],
            time: { REGULAR: days(21 - n), SICKNESS: days(n) },
            sickness: [{ ...spell, onsetOn: '2026-07-31', ...rest }],
        });
    };

    it("pays the second employer day in August on July's average", () => {
        // July averaged 110.00 and agreed 2,100.00 / 23 = 91.30: 77.00 for the one day left
        const f = figuresOf(inAugust({ days: 3, employerDays: 1, fundDays: 2, onsetMonthDailyGrossMinor: 11_000, onsetMonthAgreed: { monthlyMinor: 210_000, scheduledDays: 23 } }));
        expect(lineOf(f, 'sick-pay:2026-07-31')).toBe(7_700);
        // 620.20 x 2 / 21 = 59.0667; x 4.8% of 59.07 = 2.835
        expect(lineOf(f, 'employer:HEALTH:sickness')).toBe(284);
    });

    it("never lets August's raise into the floor of sickness that began in July", () => {
        // July: 1,000.00 over 23 days. August: raised to 1,200.00 over 21 days, 57.14 a day.
        const raised = (onsetMonthDailyGrossMinor: number) => {
            const f = figuresOf(august({
                segments: [segment({ ...AUG, salaryMinor: 120_000, absentDays: 3 })],
                time: { REGULAR: days(18), SICKNESS: days(3) },
                sickness: [{ ...spell, onsetOn: '2026-07-31', employerDays: 1, fundDays: 2, onsetMonthDailyGrossMinor, onsetMonthAgreed: { monthlyMinor: 100_000, scheduledDays: 23 } }],
            }));
            return lineOf(f, 'sick-pay:2026-07-31');
        };
        // The average, 43.48, is more than the agreed 43.478: x 70% = 30.436. August's floor would give 40.00.
        expect(raised(4_348)).toBe(3_044);
        // July averaged 40.00, so its agreed day decides: 1,000.00 / 23 x 70% = 30.4348
        expect(raised(4_000)).toBe(3_043);
    });

    it('pays no employer day again when both fell in July', () => {
        const f = figuresOf(inAugust({ days: 3, employerDays: 0, fundDays: 3 }));
        expect(f.lines.some((l) => l.code === 'EMPLOYER_SICK_PAY')).toBe(false);
        expect(f.totals.cashGrossMinor).toBe(180_000);
    });

    it('owes only health for a month wholly on the fund, and nothing is paid', () => {
        const f = figuresOf(inAugust({ days: 21, employerDays: 0, fundDays: 21 }));
        // 4.8% of 620.20 = 29.77 (29.7696)
        expect(f.totals).toMatchObject({ cashGrossMinor: 0, netPayMinor: 0, employerContributionsMinor: 2_977, employerCostMinor: 2_977 });
        expect(f.carry.dailyGrossMinor).toBe(10_000); // nothing earned: the agreed day
    });
});

describe('hours that earn more', () => {
    // 1,600.00 over 20 days: 80.00 a day, 10.00 an hour
    const base = (time: PayrollInput['time']) => july({ monthScheduledDays: 20, segments: [segment({ salaryMinor: 160_000, scheduledDays: 20 })], time });

    it('pays a worked public holiday the day and the supplement', () => {
        const f = figuresOf(base({ REGULAR: days(21), HOLIDAY: { minutes: 480, days: 0 } }));
        expect(lineOf(f, 'salary')).toBe(168_000);
        expect(lineOf(f, 'holiday')).toBe(8_000);
        expect(lineOf(f, 'floor')).toBe(80_000); // never more than the full month's
    });

    it('pays two hours of overtime at one and a half', () => {
        const f = figuresOf(base({ REGULAR: days(20), OVERTIME: { minutes: 120, days: 0 } }));
        expect(lineOf(f, 'overtime')).toBe(3_000);
        expect(f.notices).toEqual(['OVERTIME_DAY_UNKNOWN']);
        expect(figuresOf(base({ REGULAR: days(20), OVERTIME: { minutes: 120, days: 0 } }), { ...PROFILE, overtimeBp: 7_500 }).notices).toEqual([]);
    });

    it('says when overtime and holiday hours may be the same ones', () => {
        const time = { REGULAR: days(20), OVERTIME: { minutes: 60, days: 0 }, HOLIDAY: { minutes: 60, days: 0 } };
        expect(figuresOf(base(time)).notices).toContain('HOLIDAY_WITH_OVERTIME');
    });

    it('pays seven night hours on top', () => {
        const time = { REGULAR: days(20), NIGHT: { minutes: 420, days: 0 } };
        expect(lineOf(figuresOf(base(time)), 'night')).toBe(700);
        // 0.9303 x 7 = 6.5121 at the lowest rate
        expect(lineOf(figuresOf(base(time), { ...PROFILE, nightPerHourMilli: 93_030 }), 'night')).toBe(651);
    });
});

describe('components', () => {
    it('insures, taxes and pays each kind as its kind says', () => {
        const f = figuresOf(
            july({
                components: [
                    component('BONUS', 20_000),
                    component('TAXABLE_BENEFIT', 10_000),
                    component('TAX_ONLY_BENEFIT', 5_000),
                    component('EXEMPT_ALLOWANCE', 6_000),
                ],
            }),
        );
        // Insured: 1,000.00 + 200.00 + 100.00. Paid: 1,000.00 + 200.00 + 60.00. In kind: 100.00 + 50.00
        expect(f.totals.insurableBaseMinor).toBe(130_000);
        expect(f.totals.cashGrossMinor).toBe(126_000);
        expect(f.totals.benefitsInKindMinor).toBe(15_000);
        // 85.54 + 18.20 + 5.20 + 28.60 + 41.60 = 179.14
        // 1,200.00 + 150.00 - 179.14 = 1,170.86; tax 117.086; net 1,260.00 - 179.14 - 117.09
        expect(f.totals.taxBaseMinor).toBe(117_086);
        expect(f.totals.netPayMinor).toBe(96_377);
        // 106.86 + 27.30 + 7.80 + 36.40 + 6.50 + 62.40 = 247.26
        expect(f.totals.employerCostMinor).toBe(150_726);
    });

    it('takes a relief off the tax base and a deduction off net pay', () => {
        const f = figuresOf(july({ components: [component('TAX_RELIEF', 6_220), component('NET_DEDUCTION', 10_000)] }));
        // 1,000.00 - 137.80 - 62.20 = 800.00; tax 80.00; net 1,000.00 - 137.80 - 80.00 - 100.00
        expect(f.totals).toMatchObject({ taxBaseMinor: 80_000, incomeTaxMinor: 8_000, netDeductionsMinor: 10_000, netPayMinor: 68_220 });
        expect(f.totals.employerCostMinor).toBe(119_020);
    });

    it('never makes the tax base negative', () => {
        expect(figuresOf(july({ components: [component('TAX_RELIEF', 500_000)] })).totals).toMatchObject({ taxBaseMinor: 0, incomeTaxMinor: 0 });
    });
});

describe('people left to a specialist', () => {
    const worker = july().worker;
    const spell = { absenceIds: ['a1'], onsetOn: '2026-07-31', employerDays: 1, fundDays: 0, onsetMonthDailyGrossMinor: null };
    const sickDay = { REGULAR: days(20), SICKNESS: days(1) };
    const agreed = { monthlyMinor: 100_000, scheduledDays: 23 };
    const cases: readonly [PayrollIsolation, string, PayrollInput][] = [
        ['WORKER_KIND_UNSUPPORTED', 'a pensioner', july({ worker: { ...worker, kind: 'PENSIONER' } })],
        ['WORKER_KIND_UNSUPPORTED', 'a specialist case', july({ worker: { ...worker, kind: 'SPECIALIST' } })],
        ['PAY_TERMS_MISSING', 'no pay terms', july({ worker: { ...worker, payTermsId: '' } })],
        ['NO_SCHEDULE_FOR_CATEGORY', 'category I', july({ worker: { ...worker, category: 'I' } })],
        ['NO_SCHEDULE_FOR_CATEGORY', 'category II', july({ worker: { ...worker, category: 'II' } })],
        ['OCCUPATION_FLOOR_MISSING', 'a group with no floor', july({ worker: { ...worker, occupationGroup: '7' } })],
        ['SALARY_MISSING', 'no salary', july({ segments: [segment({ salaryMinor: 0 })] })],
        ['CURRENCY_UNSUPPORTED', 'a salary in another currency', july({ segments: [segment({ currency: 'BGN' })] })],
        ['CONTRACT_NOT_IN_FORCE', 'no contract', july({ segments: [] })],
        [
            'SEGMENT_DAYS_UNRECONCILED', 'an amended month with a day too many',
            july({
                segments: [segment({ to: '2026-07-12', scheduledDays: 8 }), segment({ from: '2026-07-13', salaryMinor: 120_000, scheduledDays: 15 })],
                time: { REGULAR: days(24) },
            }),
        ],
        [
            'SEGMENT_DAYS_UNRECONCILED', 'an amended month worked on a day of absence',
            july({
                segments: [segment({ to: '2026-07-12', scheduledDays: 8 }), segment({ from: '2026-07-13', salaryMinor: 120_000, scheduledDays: 15, absentDays: 1 })],
            }),
        ],
        // 22 of the 23 days are worked and nothing says where the last one went
        ['TIME_NOT_EXPLAINED', 'a scheduled day neither worked nor away', july({ time: { REGULAR: days(22) } })],
        ['TIME_NOT_EXPLAINED', 'one day short beside two of leave', july({ segments: [segment({ absentDays: 2 })], time: { REGULAR: days(20), PAID_LEAVE: days(2) } })],
        [
            'TIME_NOT_EXPLAINED', 'an amended month whose absence no pay code explains',
            july({
                segments: [segment({ to: '2026-07-12', scheduledDays: 8 }), segment({ from: '2026-07-13', salaryMinor: 120_000, scheduledDays: 15, absentDays: 1 })],
                time: { REGULAR: days(22) },
            }),
        ],
        ['SECOND_EMPLOYMENT', 'two jobs here and nothing said about the other', july({ secondEmployment: true })],
        ['TIME_MISSING', 'no approved time', july({ time: {} })],
        ['TIME_CODE_UNKNOWN', 'a code nobody defined', july({ time: { REGULAR: days(23), STANDBY: days(1) } })],
        ['SICKNESS_DAYS_UNRECONCILED', 'a sick day in no certificate', july({ time: { REGULAR: days(22), SICKNESS: days(1) } })],
        ['SICKNESS_ONSET_MONTH_UNKNOWN', "July's average unknown in August", august({ time: sickDay, sickness: [{ ...spell, onsetMonthAgreed: agreed }] })],
        ['SICKNESS_ONSET_MONTH_UNKNOWN', "July's agreed pay unknown in August", august({ time: sickDay, sickness: [{ ...spell, onsetMonthDailyGrossMinor: 4_348 }] })],
        ['INPUT_INVALID', "an onset month of no days", august({ time: sickDay, sickness: [{ ...spell, onsetMonthDailyGrossMinor: 4_348, onsetMonthAgreed: { ...agreed, scheduledDays: 0 } }] })],
        ['NET_NEGATIVE', 'more deducted than there is', july({ components: [component('NET_DEDUCTION', 77_599)] })],
        ['INPUT_INVALID', 'half a cent', july({ components: [component('BONUS', 0.5)] })],
        ['INPUT_INVALID', 'a contract outside the month', july({ segments: [segment({ to: '2026-08-02' })] })],
        ['INPUT_INVALID', 'three employer days', july({ time: { REGULAR: days(20), SICKNESS: days(3) }, sickness: [{ ...spell, employerDays: 3 }] })],
        ['COMPONENT_NOT_IN_RULES', 'food vouchers before the rules that tax them', july({ components: [component('FOOD_VOUCHER', 10_000)] })],
        ['INPUT_INVALID', 'a component twice', july({ components: [component('BONUS', 1), component('BONUS', 1)] })],
    ];

    it.each(cases)('%s: %s', (isolation, _why, input) => {
        expect(outcomeOf(input)).toEqual({ kind: 'ISOLATED', isolation });
    });

    it('covers every reason there is', () => {
        // These three exist only under the rules of 2027, and rules-2027.test.ts holds them.
        const of2027 = ['FOOD_VOUCHERS_ABOVE_LIMIT', 'PAY_BELOW_MINIMUM', 'SECOND_EMPLOYMENT_RELIEFS'];
        expect([...new Set(cases.map(([code]) => code)), ...of2027].sort()).toEqual([...PAYROLL_ISOLATIONS].sort());
    });

    it('takes a deduction that leaves exactly nothing', () => {
        expect(figuresOf(july({ components: [component('NET_DEDUCTION', 77_598)] })).totals.netPayMinor).toBe(0);
    });

    it('refuses a profile the law does not allow, and rules of another month', () => {
        expect(outcomeOf(july(), { ...PROFILE, overtimeBp: 4_999 })).toEqual({ kind: 'ISOLATED', isolation: 'INPUT_INVALID' });
        expect(outcomeOf(july(), { ...PROFILE, workAccidentBp: 111 })).toEqual({ kind: 'ISOLATED', isolation: 'INPUT_INVALID' });
        expect(calculatePayslip(july(), rules(AUGUST), PROFILE)).toEqual({ kind: 'ISOLATED', isolation: 'INPUT_INVALID' });
    });
});

describe('the explanation', () => {
    it('gives each step a key of its own, a known code and what it read', () => {
        const f = figuresOf(july({ components: [component('BONUS', 1, 'b1'), component('BONUS', 2, 'b2')] }));
        expect(new Set(f.lines.map((l) => l.key)).size).toBe(f.lines.length);
        for (const l of f.lines) {
            expect(PAYSLIP_LINE_CODES).toContain(l.code);
            expect(Object.keys(l.operands).length).toBeGreaterThan(0);
        }
        expect(f.lines.find((l) => l.key === 'employee:HEALTH')?.operands).toEqual({ fund: 'HEALTH', baseMinor: 100_003, rateBp: 320 });
    });
});

describe('the leave base a month hands on', () => {
    const worked = (n: number) =>
        figuresOf(july({ segments: [segment({ absentDays: 23 - n })], time: { REGULAR: days(n), PAID_LEAVE: days(23 - n) }, leaveDailyMinor: 4_100, leaveBaseMonthDays: 20 })).carry;

    it('is the month itself from ten worked days, and the earlier month below that', () => {
        // 1,000.00 x 10 / 23 = 434.7826, 434.78; over 10 days 43.478, 43.48
        expect(worked(10)).toMatchObject({ leaveDailyMinor: 4_348, leaveBaseMonthDays: 23 });
        expect(worked(9)).toMatchObject({ leaveDailyMinor: 4_100, leaveBaseMonthDays: 20 });
    });
});
