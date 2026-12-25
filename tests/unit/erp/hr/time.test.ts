/**
 * The pure time rules of ERP's employment records (Inflect Business P22.3):
 * a shift's minutes, paid leave, and what a month hands to payroll.
 */
import { localInstant, overtimeOf, plannedShift, shiftDay, shiftMinutes, workedMinutes } from '@/lib/erp/hr/attendance';
import { earnedLeaveDays, leaveBalance, leaveCheckDay } from '@/lib/erp/hr/leave';
import { adjustedLines, monthBlockers, monthTimeLines, type MonthEmployment, type MonthShift } from '@/lib/erp/hr/months';
import type { ContractTerms } from '@/lib/erp/hr/contracts';

const TZ = 'Europe/Sofia';
const terms: ContractTerms = {
    id: 'v1',
    revision: 1,
    changeKind: 'INITIAL',
    correctsVersionId: null,
    effectiveFrom: '2026-01-05',
    termEndsOn: null,
    workDays: [1, 2, 3, 4, 5],
    dailyMinutes: 480,
    startMinute: 540,
    breakMinutes: 60,
    annualLeaveDays: 20,
};
const at = (day: string, hhmm: string) => {
    const [h, m] = hhmm.split(':').map(Number);
    return localInstant(day, h * 60 + m, TZ);
};
const shift = (day: string, from: string, to: string, toDay = day, breakMinutes = 0) => ({
    startsAt: at(day, from),
    endsAt: at(toDay, to),
    breakMinutes,
});

describe('worked time', () => {
    it('splits a day shift into regular and overtime', () => {
        const s = shift('2026-07-08', '09:00', '20:00', '2026-07-08', 60);
        expect(workedMinutes(s)).toBe(600);
        expect(overtimeOf(600, terms, '2026-07-08')).toBe(120);
        expect(shiftMinutes(s, 120, TZ)).toEqual({ worked: 600, regular: 480, overtime: 120, night: 0, holiday: 0 });
    });

    it('counts all the work of a free day as overtime', () => {
        expect(overtimeOf(300, terms, '2026-07-11')).toBe(300);
    });

    it('counts the night on both sides of midnight, for the day the shift began', () => {
        const s = shift('2026-07-08', '20:00', '07:00', '2026-07-09');
        expect(shiftDay(s.startsAt, TZ)).toBe('2026-07-08');
        expect(shiftMinutes(s, 0, TZ).night).toBe(480);
        expect(shiftMinutes(shift('2026-07-08', '04:00', '08:00'), 0, TZ).night).toBe(120);
    });

    it('counts holiday work only for the holiday part, and carries both supplements', () => {
        // 3 March 2026 is a public holiday.
        const s = shift('2026-03-02', '22:00', '06:00', '2026-03-03');
        expect(shiftMinutes(s, 0, TZ)).toEqual({ worked: 480, regular: 480, overtime: 0, night: 480, holiday: 360 });
    });

    it('takes a long break off the supplements last', () => {
        const s = shift('2026-07-08', '22:00', '06:00', '2026-07-09', 60);
        expect(shiftMinutes(s, 0, TZ)).toMatchObject({ worked: 420, night: 420 });
    });

    it('counts the hours that were worked when the clocks change', () => {
        // 29 March 2026: 03:00 becomes 04:00. 25 October 2026: 04:00 becomes 03:00.
        expect(workedMinutes(shift('2026-03-28', '22:00', '06:00', '2026-03-29'))).toBe(420);
        expect(workedMinutes(shift('2026-10-24', '22:00', '06:00', '2026-10-25'))).toBe(540);
    });

    it('plans a day from the contract', () => {
        const p = plannedShift(terms, '2026-07-08', TZ);
        expect(p.startsAt.toISOString()).toBe('2026-07-08T06:00:00.000Z');
        expect(workedMinutes(p)).toBe(480);
    });
});

describe('paid leave', () => {
    it('earns a full year whole and a part year in proportion', () => {
        expect(earnedLeaveDays([terms], '2026-01-05', null, '2027-12-31')).toBe(40);
        expect(earnedLeaveDays([terms], '2026-07-01', null, '2026-12-31')).toBe(10);
        expect(earnedLeaveDays([terms], '2026-07-01', '2026-07-31', '2026-12-31')).toBe(2);
        expect(earnedLeaveDays([terms], '2026-07-01', null, '2026-06-30')).toBe(0);
    });

    it('follows an amendment from its own day', () => {
        const more = { ...terms, id: 'v2', revision: 2, changeKind: 'AMENDMENT' as const, effectiveFrom: '2026-07-02', annualLeaveDays: 30 };
        expect(earnedLeaveDays([terms, more], '2026-01-05', null, '2026-12-31')).toBe(25);
    });

    it('reads the balance from the ledger', () => {
        expect(leaveBalance([], 10, '2026-12-31')).toEqual({ opening: 0, earned: 10, taken: 0, available: 10, through: '2026-12-31' });
        const moves = [
            { entryKind: 'OPENING' as const, days: 4 },
            { entryKind: 'TAKEN' as const, days: -5 },
            { entryKind: 'TAKEN' as const, days: -3 },
            { entryKind: 'RETURNED' as const, days: 3 },
        ];
        expect(leaveBalance(moves, 10, '2026-12-31')).toMatchObject({ opening: 4, taken: 5, available: 9 });
        expect(leaveCheckDay('2026-07-10')).toBe('2026-12-31');
    });
});

describe('the month', () => {
    const month = { startsOn: '2026-07-01', endsOn: '2026-07-31' };
    const worked = (day: string, over: Partial<MonthShift> = {}): MonthShift => ({
        ...shift(day, '09:00', '18:00', day, 60),
        workedOn: day,
        shiftStatus: 'APPROVED',
        overtimeMinutes: 0,
        ...over,
    });
    const employment = (over: Partial<MonthEmployment> = {}): MonthEmployment => ({
        employmentId: 'e1',
        employmentNumber: 'E-0001',
        status: 'ACTIVE',
        registeredStartOn: '2026-07-29',
        actualStartOn: '2026-07-29',
        endedOn: null,
        timeZone: TZ,
        versions: [terms],
        workedShifts: [worked('2026-07-29'), worked('2026-07-30')],
        absences: [{ absenceKind: 'PAID_LEAVE', absenceStatus: 'APPROVED', startsOn: '2026-07-31', endsOn: '2026-08-04' }],
        ...over,
    });

    it('has no blocker when every scheduled day is worked or away', () => {
        expect(monthBlockers(month, [employment()], '2026-08-01')).toEqual([]);
        expect(monthTimeLines(month, employment())).toEqual([
            { employmentId: 'e1', payCode: 'REGULAR', minutes: 960, days: 2 },
            { employmentId: 'e1', payCode: 'PAID_LEAVE', minutes: 480, days: 1 },
        ]);
    });

    it('names every blocker', () => {
        const codes = (e: MonthEmployment, today = '2026-08-01') => monthBlockers(month, [e], today).map((b) => `${b.code} ${b.day}`);
        expect(codes(employment(), '2026-07-30')).toEqual(['MONTH_NOT_OVER 2026-07-31']);
        // Its last day may still be worked.
        expect(codes(employment(), '2026-07-31')).toEqual(['MONTH_NOT_OVER 2026-07-31']);
        expect(codes(employment({ workedShifts: [worked('2026-07-29')] }))).toEqual(['DAY_UNACCOUNTED 2026-07-30']);
        expect(codes(employment({ workedShifts: [worked('2026-07-29'), worked('2026-07-30', { shiftStatus: 'RECORDED' })] }))).toEqual(['SHIFT_NOT_APPROVED 2026-07-30']);
        expect(codes(employment({ workedShifts: [worked('2026-07-29'), worked('2026-07-30'), worked('2026-07-31')] }))).toEqual(['SHIFT_DURING_ABSENCE 2026-07-31']);
        expect(
            codes(employment({ absences: [{ absenceKind: 'PAID_LEAVE', absenceStatus: 'REQUESTED', startsOn: '2026-07-31', endsOn: '2026-08-04' }] })),
        ).toEqual(['LEAVE_NOT_DECIDED 2026-07-31']);
        expect(codes(employment({ status: 'READY_TO_START', actualStartOn: null, workedShifts: [], absences: [] }))).toEqual(['START_NOT_RECORDED 2026-07-29']);
        expect(codes(employment({ endedOn: '2026-07-30', absences: [] }))).toEqual([]);
    });

    it('never pays a voided shift, or a cancelled absence', () => {
        const e = employment({
            workedShifts: [worked('2026-07-29', { shiftStatus: 'VOIDED' })],
            absences: [{ absenceKind: 'SICKNESS', absenceStatus: 'CANCELLED', startsOn: '2026-07-29', endsOn: '2026-07-31' }],
        });
        expect(monthTimeLines(month, e)).toEqual([]);
    });

    it('counts two shifts of one day as one day worked', () => {
        const e = employment({
            absences: [],
            workedShifts: [
                worked('2026-07-29', shift('2026-07-29', '08:00', '12:00')),
                worked('2026-07-29', { ...shift('2026-07-29', '13:00', '18:00'), overtimeMinutes: 60 }),
            ],
        });
        expect(monthTimeLines(month, e)).toEqual([
            { employmentId: 'e1', payCode: 'REGULAR', minutes: 480, days: 1 },
            { employmentId: 'e1', payCode: 'OVERTIME', minutes: 60, days: 0 },
        ]);
    });

    it('carries the change since the last approval, a code that went away included', () => {
        const line = (employmentId: string, payCode: 'REGULAR' | 'SICKNESS', minutes: number, days: number) => ({ employmentId, payCode, minutes, days });
        expect(adjustedLines([line('e1', 'REGULAR', 480, 1)], null)).toEqual([{ ...line('e1', 'REGULAR', 480, 1), adjustedMinutes: 0, adjustedDays: 0 }]);
        expect(
            adjustedLines([line('e2', 'REGULAR', 480, 1), line('e1', 'REGULAR', 960, 2)], [line('e1', 'REGULAR', 480, 1), line('e1', 'SICKNESS', 480, 1)]),
        ).toEqual([
            { ...line('e1', 'REGULAR', 960, 2), adjustedMinutes: 480, adjustedDays: 1 },
            { ...line('e1', 'SICKNESS', 0, 0), adjustedMinutes: -480, adjustedDays: -1 },
            { ...line('e2', 'REGULAR', 480, 1), adjustedMinutes: 480, adjustedDays: 1 },
        ]);
    });
});
