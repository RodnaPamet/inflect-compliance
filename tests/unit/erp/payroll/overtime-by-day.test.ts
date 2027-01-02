/**
 * Overtime by the day it fell on, and leave pay by the ordinance (Inflect
 * Business P32.3): КТ чл. 262, 264, 177 and 224, worked out by hand. January
 * 2027 has twenty working days, so 1,600.00 a month is 80.00 a day and 10.00
 * an hour.
 */
import { ERP_PAY_CODES, monthTimeLines, type MonthEmployment, type MonthShift } from '@/lib/erp/hr/months';
import { localInstant } from '@/lib/erp/hr/attendance';
import type { PayrollInput } from '@/lib/erp/payroll/types';
import { august, days, figuresOf, january, lineOf, outcomeOf, PROFILE_2027, segment, YEAR_DAYS_2027 } from './fixtures';

const TZ = 'Europe/Sofia';
const SALARY = 160_000;
const worked = (time: PayrollInput['time'], over: Partial<PayrollInput> = {}, profile = PROFILE_2027) =>
    figuresOf(january({ segments: [segment({ from: '2027-01-01', to: '2027-01-31', scheduledDays: 20, salaryMinor: SALARY })], time: { REGULAR: days(20), ...time }, ...over }), profile);
const hours = (n: number) => ({ minutes: n * 60, days: 0 });

describe('each kind of day has its own rate', () => {
    it('pays 50% on a working day, 75% on a day of rest and 100% on a holiday', () => {
        const f = worked({ OVERTIME: hours(2), OVERTIME_REST_DAY: hours(4), OVERTIME_HOLIDAY: hours(3) });
        expect([lineOf(f, 'overtime'), lineOf(f, 'overtime-rest-day'), lineOf(f, 'overtime-holiday')]).toEqual([3_000, 7_000, 6_000]);
        expect(f.totals.cashGrossMinor).toBe(SALARY + 16_000);
        expect(f.notices).not.toContain('OVERTIME_DAY_UNKNOWN');
    });

    it('pays an agreed rate where it is higher, and never less than the law', () => {
        const generous = { ...PROFILE_2027, overtimeBp: 8_000, holidayBp: 12_000 };
        const f = worked({ OVERTIME: hours(1), OVERTIME_REST_DAY: hours(1), OVERTIME_HOLIDAY: hours(1) }, {}, generous);
        expect([lineOf(f, 'overtime'), lineOf(f, 'overtime-rest-day'), lineOf(f, 'overtime-holiday')]).toEqual([1_800, 1_800, 2_200]);
    });

    it('pays holiday work inside the agreed time the supplement alone, for the day is in the salary', () => {
        const f = worked({ HOLIDAY: hours(8) });
        expect([lineOf(f, 'holiday'), lineOf(f, 'overtime-holiday')]).toEqual([8_000, undefined]);
        expect(f.notices).not.toContain('HOLIDAY_WITH_OVERTIME');
    });

    it('never gives the new codes to a month of 2026', () => {
        const outcome = outcomeOf(august({ time: { REGULAR: days(21), OVERTIME_REST_DAY: hours(1) } }));
        expect(outcome).toMatchObject({ kind: 'ISOLATED', isolation: 'TIME_CODE_UNKNOWN' });
    });
});

describe('leave pay without a month to take it from', () => {
    it('divides the agreed pay by the year\'s average month of working days', () => {
        // 1,600.00 × 12 ÷ 249 is 77.1084 a day; five days are 385.54
        const f = worked({ REGULAR: days(15), PAID_LEAVE: days(5) }, { segments: [segment({ from: '2027-01-01', to: '2027-01-31', scheduledDays: 20, absentDays: 5, salaryMinor: SALARY })] });
        const line = f.lines.find((l) => l.code === 'PAID_LEAVE');
        expect(line).toMatchObject({ amountMinor: 38_554, operands: { dailyMinor: 7_711, agreedMonthlyMinor: SALARY, yearScheduledDays: YEAR_DAYS_2027 } });
    });

    it('never pays a full day under the day of the minimum wage', () => {
        // 660.00 over the twenty days of January is 33.00, and the average day of the month before was 30.00
        const low = { leaveDailyMinor: 3_000, segments: [segment({ from: '2027-01-01', to: '2027-01-31', scheduledDays: 20, absentDays: 5, salaryMinor: 76_200 })] };
        const f = worked({ REGULAR: days(15), PAID_LEAVE: days(5) }, low);
        expect(f.lines.find((l) => l.code === 'PAID_LEAVE')).toMatchObject({ amountMinor: 16_500, operands: { dailyMinor: 3_300 } });
    });

    it('asks for the year\'s days, and an older month never has them', () => {
        expect(outcomeOf(january({ yearScheduledDays: undefined }), PROFILE_2027)).toMatchObject({ kind: 'ISOLATED', isolation: 'INPUT_INVALID' });
        expect(outcomeOf(january({ yearScheduledDays: 0 }), PROFILE_2027)).toMatchObject({ isolation: 'INPUT_INVALID' });
        expect(outcomeOf(august({ yearScheduledDays: 249 }))).toMatchObject({ isolation: 'INPUT_INVALID' });
    });
});

describe('a month\'s lines', () => {
    const person: MonthEmployment = {
        employmentId: 'e1', employmentNumber: '1', status: 'ACTIVE', timeZone: TZ, registeredStartOn: '2026-01-05', actualStartOn: '2026-01-05', endedOn: null,
        versions: [{
            id: 'v1', revision: 1, changeKind: 'INITIAL', correctsVersionId: null, effectiveFrom: '2026-01-05', termEndsOn: null,
            workDays: [1, 2, 3, 4, 5], dailyMinutes: 480, startMinute: 540, breakMinutes: 60, annualLeaveDays: 20,
        }],
        workedShifts: [], absences: [],
    };
    const shift = (day: string, from: number, hoursLong: number, overtimeMinutes: number): MonthShift => ({
        workedOn: day, shiftStatus: 'APPROVED', breakMinutes: 0, overtimeMinutes,
        startsAt: localInstant(day, from * 60, TZ), endsAt: new Date(localInstant(day, from * 60, TZ).getTime() + hoursLong * 3_600_000),
    });
    const lines = (month: string, last: string, shifts: MonthShift[]) =>
        Object.fromEntries(monthTimeLines({ startsOn: `${month}-01`, endsOn: last }, { ...person, workedShifts: shifts }).map((l) => [l.payCode, l.minutes]));

    it('tells working days, days of rest and holidays apart, each minute by its own day', () => {
        const march = lines('2027-03', '2027-03-31', [
            shift('2027-03-02', 9, 10, 120), // Tuesday, two hours over
            shift('2027-03-03', 9, 10, 120), // Liberation Day: eight hours of the day and two over
            shift('2027-03-06', 9, 4, 240), // Saturday
            shift('2027-03-12', 22, 4, 240), // Friday 22:00 to Saturday 02:00, all of it overtime
        ]);
        expect(march).toMatchObject({ REGULAR: 960, OVERTIME: 120 + 120, OVERTIME_REST_DAY: 240 + 120, OVERTIME_HOLIDAY: 120, HOLIDAY: 480, NIGHT: 240 });
    });

    it('takes a holiday that falls on a day of rest for a holiday', () => {
        // Saturday 1 May 2027 is a public holiday.
        expect(lines('2027-05', '2027-05-31', [shift('2027-05-01', 9, 4, 240)])).toEqual({ OVERTIME_HOLIDAY: 240 });
    });

    it('leaves the months of 2026 as they were approved', () => {
        expect(lines('2026-10', '2026-10-31', [shift('2026-10-03', 9, 4, 240)])).toEqual({ OVERTIME: 240 });
    });

    it('writes the codes in one order', () => {
        expect(ERP_PAY_CODES.indexOf('OVERTIME_REST_DAY')).toBe(2);
    });
});
