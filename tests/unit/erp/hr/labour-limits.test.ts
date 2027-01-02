/**
 * The Labour Code's limits on overtime (Inflect Business P32.3): each limit
 * just under, at and over, and the day a passed limit belongs to. The figures
 * are those of КТ чл. 146.
 */
import {
    adultOn, overtimeReadFrom, overtimeStanding, overtimeWorkOf, OVERTIME_YEAR_MINUTES,
    type OvertimeFindingCode, type OvertimeWork,
} from '@/lib/erp/hr/labour-limits';
import { localInstant } from '@/lib/erp/hr/attendance';
import type { ContractTerms } from '@/lib/erp/hr/contracts';
import { egnBirthDay } from '@/lib/erp/hr/identifiers';

const TZ = 'Europe/Sofia';
const terms: ContractTerms = {
    id: 'v1', revision: 1, changeKind: 'INITIAL', correctsVersionId: null, effectiveFrom: '2026-01-05', termEndsOn: null,
    workDays: [1, 2, 3, 4, 5], dailyMinutes: 480, startMinute: 540, breakMinutes: 60, annualLeaveDays: 20,
};
const FEBRUARY = { startsOn: '2027-02-01', endsOn: '2027-02-28' };
const MARCH = { startsOn: '2027-03-01', endsOn: '2027-03-31' };

/** `minutes` of day overtime on a working day, in a case of чл. 144, т. 6, by somebody nobody protects. */
const on = (day: string, minutes: number, over: Partial<OvertimeWork> = {}): OvertimeWork => ({
    day, minutes, night: 0, workingDay: true, overtimeCase: 6, person: 'NOT_PROTECTED', ...over,
});
const free = (day: string, minutes: number, over: Partial<OvertimeWork> = {}) => on(day, minutes, { workingDay: false, ...over });
const standing = (work: OvertimeWork[], over: Partial<Parameters<typeof overtimeStanding>[0]> = {}) =>
    overtimeStanding({ month: FEBRUARY, work, versions: [terms], yearLimitMinutes: OVERTIME_YEAR_MINUTES, adultFrom: null, ...over });
const codes = (work: OvertimeWork[], over: Partial<Parameters<typeof overtimeStanding>[0]> = {}): OvertimeFindingCode[] => standing(work, over).findings.map((f) => f.code);

describe('each limit, just under, at and over', () => {
    it.each([
        ['two working days in a row', 'TWO_DAYS', (n: number) => [on('2027-02-02', 60), on('2027-02-03', n - 60)], 180],
        ['two working days, at night', 'TWO_DAYS_NIGHT', (n: number) => [on('2027-02-02', 60, { night: 60 }), on('2027-02-03', n - 60, { night: n - 60 })], 120],
        ['a week', 'WEEK', (n: number) => [free('2027-02-06', 180), free('2027-02-07', n - 180)], 360],
        ['a week, at night', 'WEEK_NIGHT', (n: number) => [free('2027-02-06', 120, { night: 120 }), free('2027-02-07', n - 120, { night: n - 120 })], 240],
        ['a month', 'MONTH', (n: number) => [...['02-06', '02-07', '02-13', '02-14', '02-20', '02-21', '02-27'].map((d) => free(`2027-${d}`, 180)), free('2027-02-28', 180), on('2027-02-03', 120), on('2027-02-10', 120), on('2027-02-17', n - 1680)], 1800],
        ['a month, at night', 'MONTH_NIGHT', (n: number) => ['02-06', '02-07', '02-13', '02-14', '02-20', '02-21', '02-27', '02-28'].map((d, i) => free(`2027-${d}`, i < 7 ? 150 : n - 1050, { night: i < 7 ? 150 : n - 1050 })), 1200],
    ] as const)('%s', (_name, code, work, limit) => {
        expect(codes(work(limit - 1))).not.toContain(code);
        expect(codes(work(limit))).not.toContain(code);
        const over = standing(work(limit + 1)).findings.find((f) => f.code === code);
        expect(over).toMatchObject({ minutes: limit + 1, limitMinutes: limit });
    });

    it('a year: 150 hours, or what a collective agreement allows', () => {
        // Overtime of earlier months, and then the minutes that reach the limit in March.
        const before = (n: number) => [on('2027-01-15', 5_000), on('2027-02-15', 4_000 - 60), on('2027-03-10', n)];
        const inMarch = (n: number, yearLimitMinutes = OVERTIME_YEAR_MINUTES) => standing(before(n), { month: MARCH, yearLimitMinutes });
        expect(inMarch(59).findings).toEqual([]);
        expect(inMarch(60)).toMatchObject({ findings: [], use: { yearMinutes: 9_000, yearLimitMinutes: 9_000, monthMinutes: 60 } });
        expect(inMarch(61).findings).toEqual([{ code: 'YEAR', from: '2027-01-01', to: '2027-12-31', day: '2027-03-10', minutes: 9_001, limitMinutes: 9_000 }]);
        expect(inMarch(61, 18_000).findings).toEqual([]);
    });
});

describe('the periods', () => {
    it('counts a week across a month\'s end once, in the month it was passed in', () => {
        // Monday 29 March to Sunday 4 April 2027.
        const work = [on('2027-03-29', 120), on('2027-03-31', 120), on('2027-04-02', 180)];
        const april = { startsOn: '2027-04-01', endsOn: '2027-04-30' };
        expect(codes(work, { month: MARCH })).toEqual([]);
        expect(standing(work, { month: april }).findings).toEqual([{ code: 'WEEK', from: '2027-03-29', to: '2027-04-04', day: '2027-04-02', minutes: 420, limitMinutes: 360 }]);
        // Passed in March already: April is not asked again.
        const early = [on('2027-03-29', 170), on('2027-03-31', 180), free('2027-04-03', 60)];
        expect(codes([...early, on('2027-03-30', 11)], { month: MARCH })).toContain('WEEK');
        expect(codes([...early, on('2027-03-30', 11)], { month: april })).toEqual([]);
    });

    it('counts the week of the new year from December', () => {
        expect(overtimeReadFrom('2027-02-01')).toBe('2026-12-18');
        const january = { startsOn: '2027-01-01', endsOn: '2027-01-31' };
        // Monday 28 December 2026 to Sunday 3 January 2027; the year itself counts January alone.
        const found = standing([on('2026-12-30', 180), free('2027-01-02', 181)], { month: january });
        expect(found.findings.map((f) => f.code)).toEqual(['WEEK']);
        expect(found.use.yearMinutes).toBe(181);
    });

    it('takes Friday and Monday for two working days in a row, and a day of rest for neither', () => {
        expect(codes([on('2027-02-05', 100), on('2027-02-08', 81)])).toEqual(['TWO_DAYS']);
        expect(codes([on('2027-02-05', 100), free('2027-02-06', 200), on('2027-02-08', 80)])).toEqual([]);
        // Wednesday 3 March is a public holiday: Tuesday and Thursday are neighbours.
        expect(codes([on('2027-03-02', 100), on('2027-03-04', 81)], { month: MARCH })).toEqual(['TWO_DAYS']);
    });

    it('holds one long day to the limit of two', () => {
        expect(codes([on('2027-02-02', 181)])).toEqual(['TWO_DAYS']);
    });
});

describe('somebody who left and came back', () => {
    it('goes on counting, and answers under the contract of the day', () => {
        const before = [on('2027-01-15', 5_000), on('2027-02-05', 100)];
        const after = [on('2027-02-08', 81), on('2027-02-15', 3_900)];
        expect(standing(after, { elsewhere: [{ versions: [terms], work: before }], versions: [{ ...terms, effectiveFrom: '2027-02-08' }] })).toMatchObject({ use: { yearMinutes: 9_081 }, findings: expect.arrayContaining([expect.objectContaining({ code: 'YEAR', day: '2027-02-15' }), expect.objectContaining({ code: 'TWO_DAYS', day: '2027-02-08', minutes: 181 })]) });
        // The earlier contract is not asked about a day it no longer covered, nor for the other's case.
        expect(codes(before, { elsewhere: [{ versions: [terms], work: [...after, on('2027-02-16', 30, { overtimeCase: null })] }] })).toEqual([]);
    });
});

describe('the cases and the people', () => {
    it('leaves the overtime of т. 1 to 4 out of the limits, and says how much it was', () => {
        const urgent = standing([on('2027-02-02', 600, { overtimeCase: 4 }), on('2027-02-03', 180)]);
        expect(urgent.findings).toEqual([]);
        expect(urgent.use).toMatchObject({ monthMinutes: 180, yearMinutes: 180, outsideLimitsMinutes: 600 });
        expect(codes([on('2027-02-02', 600, { overtimeCase: 5 })])).toEqual(['WEEK', 'TWO_DAYS']);
    });

    it('asks for the case of every overtime, and counts it meanwhile', () => {
        expect(codes([on('2027-02-02', 60, { overtimeCase: null, person: null })])).toEqual(['CASE_NOT_RECORDED']);
        expect(codes([on('2027-02-02', 181, { overtimeCase: null, person: null })])).toEqual(['CASE_NOT_RECORDED', 'TWO_DAYS']);
    });

    it('says one thing of everybody who may not work overtime, whatever the reason', () => {
        expect(codes([on('2027-02-02', 60, { person: 'NOT_ALLOWED' })])).toEqual(['PERSON_NOT_ALLOWED']);
        expect(codes([on('2027-02-02', 60, { person: 'AGREED_IN_WRITING' })])).toEqual([]);
        // A minor, even where the case is urgent; on the birthday itself no longer.
        const minor = { adultFrom: '2027-02-10' };
        expect(codes([on('2027-02-09', 30, { overtimeCase: 4 })], minor)).toEqual(['PERSON_NOT_ALLOWED']);
        expect(codes([on('2027-02-10', 30)], minor)).toEqual([]);
    });

    it('reads the birth day from an ЕГН and adds eighteen years', () => {
        expect(egnBirthDay('0942100000')).toBe('2009-02-10');
        expect(adultOn('2009-02-10')).toBe('2027-02-10');
        expect(adultOn('2008-02-29')).toBe('2026-03-01');
    });
});

describe('a shift\'s overtime as the limits read it', () => {
    const at = (day: string, hour: number) => localInstant(day, hour * 60, TZ);
    it('reads its day, its night part and whether the day is a working one', () => {
        // 15:00 to 01:00 with an hour's break: nine hours, the last one overtime, all of it at night.
        const late = { workedOn: '2027-02-02', startsAt: at('2027-02-02', 15), endsAt: at('2027-02-03', 1), breakMinutes: 60, overtimeMinutes: 60 };
        expect(overtimeWorkOf(late, [terms], TZ, { overtimeCase: 6, person: 'NOT_PROTECTED' })).toEqual({ day: '2027-02-02', minutes: 60, night: 60, workingDay: true, overtimeCase: 6, person: 'NOT_PROTECTED' });
        const saturday = { workedOn: '2027-02-06', startsAt: at('2027-02-06', 9), endsAt: at('2027-02-06', 13), breakMinutes: 0, overtimeMinutes: 240 };
        expect(overtimeWorkOf(saturday, [terms], TZ, null)).toEqual({ day: '2027-02-06', minutes: 240, night: 0, workingDay: false, overtimeCase: null, person: null });
    });
});
