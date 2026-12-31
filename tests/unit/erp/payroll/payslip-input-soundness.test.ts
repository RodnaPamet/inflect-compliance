/**
 * Inputs a payslip is never worked out from: a day, a minute or a cent that
 * cannot be is isolated, never calculated with. And the certificates of one
 * sickness are read in one order whatever order they are stored in.
 */
import { calculatePayslip, zeroPayslip } from '@/lib/erp/payroll/engine';
import { sicknessSpells } from '@/lib/erp/payroll/episodes';
import type { PayrollInput, PayrollRuleset } from '@/lib/erp/payroll/types';
import { days, figuresOf, july, JULY, lineOf, outcomeOf, PROFILE, rules, segment, sides } from './fixtures';

const INVALID = { kind: 'ISOLATED', isolation: 'INPUT_INVALID' };

describe('an input that cannot be', () => {
    it.each<[string, Partial<PayrollInput>]>([
        ['a month of no working days', { monthScheduledDays: 0 }],
        ['a month of 32 working days', { monthScheduledDays: 32 }],
        ['a month of half a day', { monthScheduledDays: 22.5 }],
        ['unused leave below zero', { unusedLeaveDays: -1 }],
        ['a leave base of half a cent', { leaveDailyMinor: 4_347.5 }],
        ['a leave base from a month of no days', { leaveDailyMinor: 4_348, leaveBaseMonthDays: 0 }],
        ['a leave base from a month of part days', { leaveDailyMinor: 4_348, leaveBaseMonthDays: 21.5 }],
        ['a contract of no minutes a day', { segments: [segment({ dailyMinutes: 0 })] }],
        ['more days away than scheduled', { segments: [segment({ absentDays: 24 })] }],
        ['scheduled days below zero', { segments: [segment({ scheduledDays: -1 })] }],
        ['a contract that ends before it starts', { segments: [segment({ from: '2026-07-31', to: '2026-07-01' })] }],
        ['time below zero', { time: { REGULAR: { minutes: -480, days: 23 } } }],
        ['a part of a day worked', { time: { REGULAR: { minutes: 480, days: 0.5 } } }],
        ['a contract scheduled for more days than the month has', { segments: [segment({ scheduledDays: 24 })], time: { REGULAR: days(24) } }],
        ['more leave than the contract has days', { time: { PAID_LEAVE: days(24) } }],
    ])('is isolated: %s', (_name, over) => {
        expect(outcomeOf(july(over))).toEqual(INVALID);
    });

    it('is not one at the edge: a month of 31 scheduled days is calculated', () => {
        const everyDay = july({ monthScheduledDays: 31, segments: [segment({ scheduledDays: 31 })], time: { REGULAR: days(31) } });
        expect(lineOf(figuresOf(everyDay), 'salary')).toBe(100_000);
    });
});

describe('contributions rounded together', () => {
    it('are nothing for a side that owes none of them', () => {
        const base = rules(JULY);
        const noEmployeeShare: PayrollRuleset = {
            ...base,
            schedules: Object.fromEntries(Object.entries(base.schedules).map(([key, rates]) => [
                key, rates.map((r) => (base.roundedTogether.includes(r.fund) ? { ...r, employeeBp: 0 } : r)),
            ])),
        };
        const outcome = calculatePayslip(july(), noEmployeeShare, PROFILE);
        if (outcome.kind !== 'CALCULATED') throw new RangeError(outcome.isolation);
        // The employer's 8.22%, 2.10% and 0.60% of 1,000.00 stand; the employee's three are gone.
        expect(sides(outcome.figures)).toMatchObject({ PENSIONS: [8_220, 0], SICKNESS_MATERNITY: [2_100, 0], UNEMPLOYMENT: [600, 0], HEALTH: [4_800, 3_200] });
    });
});

describe('the payslip of a month that pays nothing', () => {
    it('hands the leave base on untouched, with the month it came from when that is known', () => {
        const carried = (over: Partial<PayrollInput>) => zeroPayslip(july(over), rules(JULY)).carry;
        expect(carried({ leaveDailyMinor: 4_348, leaveBaseMonthDays: 23 })).toEqual({ dailyGrossMinor: null, leaveDailyMinor: 4_348, leaveBaseMonthDays: 23 });
        expect(carried({ leaveDailyMinor: 4_348 })).toEqual({ dailyGrossMinor: null, leaveDailyMinor: 4_348, leaveBaseMonthDays: null });
    });
});

describe('certificates that start on one day', () => {
    it('are one sickness, the shorter first and then by id, however they are stored', () => {
        const a = { id: 'a', startsOn: '2026-07-01', endsOn: '2026-07-03' };
        const b = { id: 'b', startsOn: '2026-07-01', endsOn: '2026-07-03' };
        const longer = { id: '0', startsOn: '2026-07-01', endsOn: '2026-07-10' };
        const one = [{ absenceIds: ['a', 'b', '0'], onsetOn: '2026-07-01', endsOn: '2026-07-10' }];
        expect(sicknessSpells([longer, b, a])).toEqual(one);
        expect(sicknessSpells([a, b, longer])).toEqual(one);
        expect(sicknessSpells([b, longer, a])).toEqual(one);
    });
});
