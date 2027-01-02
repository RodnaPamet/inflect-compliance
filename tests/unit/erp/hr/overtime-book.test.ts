/** The book of overtime and the year's totals (Inflect Business P32.3): pure rules. */
import { bookSheet, clockHours, dayKindOf, overtimePaid, overtimeYearReport, sharedByMinutes, type BookEntry } from '@/lib/erp/hr/overtime-book';
import type { OvertimeBookRow } from '@/lib/erp/hr/labour-wire';
import type { PayslipLine } from '@/lib/erp/payroll/types';

const minutes = (over: Partial<{ workingDay: number; restDay: number; holiday: number; night: number }>) => ({ workingDay: 0, restDay: 0, holiday: 0, night: 0, ...over });
const line = (key: string, amountMinor: number, minutes: number) => ({ key, amountMinor, operands: { minutes } }) as unknown as PayslipLine;
const row = (over: Partial<OvertimeBookRow> = {}): OvertimeBookRow => ({
    shiftId: 's', employmentNumber: 'E-1', statutoryName: 'Иван Петров', orderNumber: '7', orderedOn: '2027-02-08', overtimeCase: 6, startsAt: '2027-02-09T16:00:00.000Z',
    endsAt: '2027-02-09T17:30:00.000Z', timeZone: 'Europe/Sofia', minutes: 90, nightMinutes: 0, dayKind: 'WORKING_DAY', amountMinor: 1_250, restDayOn: null, ...over,
});
const entry = (over: Partial<BookEntry> = {}): BookEntry => ({ ...minutes({ workingDay: 90 }), employmentId: 'e-1', employeeId: 'p-1', row: row(), ...over });

describe('what was paid for a shift', () => {
    it('shares an amount to the cent, the rest to the largest remainders', () => {
        expect(sharedByMinutes(100, [60, 60, 60])).toEqual([34, 33, 33]);
        expect(sharedByMinutes(1_001, [30, 90])).toEqual([250, 751]);
        expect(sharedByMinutes(5, [])).toEqual([]);
        expect(sharedByMinutes(0, [0, 0])).toEqual([0, 0]);
    });

    it('takes each kind of day from its own line', () => {
        const slip = { engine: 'payroll-engine/3' as const, lines: [line('overtime', 900, 180), line('overtime-rest-day', 2_100, 60), line('overtime-holiday', 500, 30)] };
        expect(overtimePaid(slip, [minutes({ workingDay: 60 }), minutes({ workingDay: 120, restDay: 60 }), minutes({ holiday: 30 })])).toEqual([300, 2_700, 500]);
    });

    it('shares the one line of a payslip from before 2027 whatever the day was', () => {
        const slip = { engine: 'payroll-engine/2' as const, lines: [line('overtime', 900, 180)] };
        expect(overtimePaid(slip, [minutes({ workingDay: 60 }), minutes({ restDay: 120 })])).toEqual([300, 600]);
    });

    it('says nothing when the payslip and the shifts speak of different overtime', () => {
        const slip = { engine: 'payroll-engine/3' as const, lines: [line('overtime', 900, 60)] };
        // An hour was added and approved after the payslip was made.
        expect(overtimePaid(slip, [minutes({ workingDay: 60 }), minutes({ workingDay: 60 })])).toEqual([null, null]);
        expect(overtimePaid(slip, [minutes({ restDay: 60 })])).toEqual([null]);
        expect(overtimePaid(slip, [minutes({ workingDay: 60 }), minutes({ holiday: 60 })])).toEqual([null, null]);
        expect(overtimePaid({ engine: 'payroll-engine/3', lines: [] }, [minutes({ workingDay: 60 })])).toEqual([null]);
    });

    it('names a shift over midnight as more than one kind of day', () => {
        expect([minutes({ restDay: 5 }), minutes({ holiday: 5 }), minutes({ workingDay: 5 }), minutes({ restDay: 5, workingDay: 5 })].map(dayKindOf)).toEqual(['REST_DAY', 'HOLIDAY', 'WORKING_DAY', 'MIXED']);
    });
});

describe('the year', () => {
    const terms = { yearHours: 150, agreementReference: null, openMonths: ['2027-04'] };
    const long = (hours: number, over: Partial<BookEntry> = {}, of: Partial<OvertimeBookRow> = {}) => entry({ workingDay: hours * 60, row: row({ minutes: hours * 60, ...of }), ...over });

    it('counts people once and adds up by kind of day and by case', () => {
        const report = overtimeYearReport(2027, [
            entry(), entry({ employmentId: 'e-2', row: row({ overtimeCase: null, orderNumber: null, orderedOn: null, amountMinor: null }) }),
            entry({ employmentId: 'e-3', employeeId: 'p-2', ...minutes({ restDay: 60, night: 30 }), row: row({ minutes: 60, overtimeCase: 1 }) }),
        ], terms);
        expect(report).toMatchObject({ dueOn: '2028-01-31', people: 2, minutes: 240, workingDayMinutes: 180, restDayMinutes: 60, holidayMinutes: 0, nightMinutes: 30, withoutOrder: 1, withoutAmount: 1, openMonths: ['2027-04'] });
        expect(report.byCase).toEqual([{ overtimeCase: 1, people: 1, minutes: 60 }, { overtimeCase: 6, people: 1, minutes: 90 }, { overtimeCase: null, people: 1, minutes: 90 }]);
    });

    it('counts who passed the year’s limit, and leaves out the cases the limit does not reach', () => {
        expect(overtimeYearReport(2027, [long(150)], terms).overYearLimit).toBe(0);
        expect(overtimeYearReport(2027, [long(150), long(1)], terms).overYearLimit).toBe(1);
        expect(overtimeYearReport(2027, [long(150), long(50, {}, { overtimeCase: 4 })], terms).overYearLimit).toBe(0);
        // The limit is the person's, under whatever contract they worked.
        expect(overtimeYearReport(2027, [long(150), long(1, { employmentId: 'e-2' })], terms).overYearLimit).toBe(1);
        expect(overtimeYearReport(2027, [long(151)], { ...terms, yearHours: 300 }).overYearLimit).toBe(0);
    });
});

it('writes the book with hours and minutes, local times and nothing for what is not known', () => {
    const report = overtimeYearReport(2027, [], { yearHours: 150, agreementReference: null, openMonths: [] });
    const sheet = bookSheet({ bookId: 'b', employerName: 'Демо', year: 2027, rows: [row(), row({ amountMinor: null, orderNumber: null, orderedOn: null })], report }, 'bg');
    const text = sheet.map((r) => r.join('|')).join('\n');
    expect(text).toContain('09.02.2027 г. 18:00|09.02.2027 г. 19:30|1:30|работен ден|12.50');
    expect(text).not.toMatch(/null|undefined|NaN/);
    expect([clockHours(0), clockHours(5), clockHours(605)]).toEqual(['0:00', '0:05', '10:05']);
});
