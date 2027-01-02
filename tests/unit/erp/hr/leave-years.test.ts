/**
 * The leave of each year and its end (Inflect Business P32.3): КТ чл. 155,
 * 173, 176 and 176а.
 */
import { leaveLapsesAfter, leaveNotices, leaveYears, serviceReachedOn, type LeaveYearsInput } from '@/lib/erp/hr/leave-years';
import { earnedLeaveByYear } from '@/lib/erp/hr/leave';
import type { ContractTerms } from '@/lib/erp/hr/contracts';

const of = (over: Partial<LeaveYearsInput> = {}) =>
    leaveYears({ earned: [{ year: 2024, days: 20 }, { year: 2025, days: 20 }, { year: 2026, days: 20 }], opening: null, taken: [], postponed: [], through: '2026-12-31', ...over });
const took = (endsOn: string, days: number, startsOn = endsOn) => ({ days, startsOn, endsOn });
const left = (years: ReturnType<typeof leaveYears>) => Object.fromEntries(years.years.map((y) => [y.year, y.left]));

describe('two years after the end of its year', () => {
    it('keeps the last day and loses it the next morning', () => {
        expect(leaveLapsesAfter(2024)).toBe('2026-12-31');
        expect(of()).toMatchObject({ lapsed: 0, available: 60 });
        const after = of({ through: '2027-01-01' });
        expect(after).toMatchObject({ lapsed: 20, available: 40 });
        expect(after.years[0]).toMatchObject({ year: 2024, lapsed: 20, left: 0, lapsesAfter: null });
        expect(after.years[1]).toMatchObject({ year: 2025, lapsed: 0, left: 20, lapsesAfter: '2027-12-31' });
    });

    it('takes the oldest days first, and only those still open when the leave began', () => {
        expect(left(of({ taken: [took('2026-07-10', 25)] }))).toEqual({ 2024: 0, 2025: 15, 2026: 20 });
        // Begun after 2024's days lapsed: they are gone, and 2025 pays for it.
        const late = of({ taken: [took('2027-02-10', 5)], through: '2027-02-28' });
        expect([left(late), late.lapsed]).toEqual([{ 2024: 0, 2025: 15, 2026: 20 }, 20]);
        // Begun before the year's end and finished after it.
        const over = of({ taken: [took('2027-01-06', 5, '2026-12-28')], through: '2027-01-31' });
        expect([left(over), over.lapsed]).toEqual([{ 2024: 0, 2025: 20, 2026: 20 }, 15]);
    });

    it('gives back leave that was returned', () => {
        expect(left(of({ taken: [took('2026-07-10', 5), took('2026-07-10', -5)] }))).toEqual({ 2024: 20, 2025: 20, 2026: 20 });
    });

    it('says so when more was taken than was ever given', () => {
        expect(of({ earned: [{ year: 2026, days: 10 }], taken: [took('2026-07-10', 12)] }).available).toBe(-2);
    });
});

describe('leave that was postponed', () => {
    it('counts from the end of the year the reason fell away', () => {
        const postponed = [{ year: 2024, days: 8, reasonEndedIn: 2025 }];
        const after = of({ postponed, through: '2027-01-01' });
        expect(after.years[0]).toMatchObject({ given: 20, postponed: 8, lapsed: 12, left: 8, lapsesAfter: '2027-12-31' });
        expect(of({ postponed, through: '2028-01-01' }).years[0]).toMatchObject({ lapsed: 20, left: 0 });
    });
    it('does not lapse while the reason stands', () => {
        const standing = of({ postponed: [{ year: 2024, days: 8, reasonEndedIn: null }], through: '2030-01-01' });
        expect(standing.years[0]).toMatchObject({ lapsed: 12, left: 8, lapsesAfter: null });
    });
    it('takes the days that lapse first, not the oldest year, so none lapses for having been postponed', () => {
        // Five days of 2024 may be used until the end of 2029, and those of 2025 only until the end of 2027.
        const standing = of({ postponed: [{ year: 2024, days: 20, reasonEndedIn: 2027 }], taken: [{ days: 25, startsOn: '2027-03-01', endsOn: '2027-04-02' }], through: '2027-12-31' });
        expect(standing.years.map((y) => [y.year, y.taken])).toEqual([[2024, 0], [2025, 20], [2026, 5]]);
        const waiting = of({ postponed: [{ year: 2024, days: 20, reasonEndedIn: null }], taken: [{ days: 41, startsOn: '2027-03-01', endsOn: '2027-04-27' }], through: '2027-12-31' });
        expect(waiting.years.map((y) => [y.year, y.taken])).toEqual([[2024, 1], [2025, 20], [2026, 20]]);
    });
    it('never postpones more than the year gave', () => {
        expect(of({ postponed: [{ year: 2024, days: 50, reasonEndedIn: 2026 }] }).years[0]).toMatchObject({ given: 20, postponed: 20 });
    });
});

describe('days brought in', () => {
    const opening = { days: 30, asOf: '2026-01-01', years: null };
    it('go to the last year they can be from until somebody states their years', () => {
        const unknown = of({ earned: [], opening });
        expect(unknown.years.map((y) => [y.year, y.given])).toEqual([[2025, 30]]);
        expect(unknown.openingYearsStated).toBe(false);
        const known = of({ earned: [], opening: { ...opening, years: [{ year: 2023, days: 10 }, { year: 2025, days: 20 }] } });
        expect([known.openingYearsStated, known.lapsed, known.available]).toEqual([true, 10, 20]);
    });
});

describe('what a person should know', () => {
    const service = { stated: true, startOn: '2024-01-01' };
    const at = (today: string, over: Partial<LeaveYearsInput> = {}, firstWholeYear = 2024) => leaveNotices(of({ through: today, ...over }), today, firstWholeYear, service).map((n) => [n.code, n.year, n.days]);

    it('names what lapses this year, and last year\'s days before and after June', () => {
        expect(at('2026-06-30')).toEqual([
            ['LAPSES_THIS_YEAR', 2024, 20], ['PAST_JUNE', 2024, 20], ['USE_BY_JUNE', 2025, 20], ['HALF_NOT_USED', 2025, 10],
        ]);
        expect(at('2026-07-01').map(([code, year]) => [code, year])).toContainEqual(['PAST_JUNE', 2025]);
    });
    it('holds half of a year\'s leave to the year itself, where ERP saw all of it', () => {
        const earned = [{ year: 2025, days: 20 }];
        const halves = (days: number, year = 2024) => at('2026-02-01', { earned, taken: [took('2025-08-01', days)] }, year).map(([code]) => code);
        expect(halves(9)).toContain('HALF_NOT_USED');
        expect(halves(10)).not.toContain('HALF_NOT_USED');
        expect(halves(0, 2026)).not.toContain('HALF_NOT_USED');
    });
});

describe('the first leave of a first job', () => {
    it('waits for four months of service, less what was brought in', () => {
        expect([0, 1, 4, 9].map((n) => serviceReachedOn('2027-01-11', n))).toEqual(['2027-05-11', '2027-04-11', '2027-01-11', '2027-01-11']);
        expect(serviceReachedOn('2026-10-31', 0)).toBe('2027-02-28');
    });
    it('is a warning until somebody states the service', () => {
        const notices = (stated: boolean, today: string) => leaveNotices(of({ earned: [] }), today, 2027, { stated, startOn: '2027-01-11' });
        expect(notices(false, '2027-02-01')).toEqual([{ code: 'SERVICE_NOT_STATED', year: null, days: null, day: '2027-05-11' }]);
        expect([notices(true, '2027-02-01'), notices(false, '2027-05-11')]).toEqual([[], []]);
    });
});

describe('leave earned by year', () => {
    const terms: ContractTerms = {
        id: 'v1', revision: 1, changeKind: 'INITIAL', correctsVersionId: null, effectiveFrom: '2026-07-01', termEndsOn: null,
        workDays: [1, 2, 3, 4, 5], dailyMinutes: 480, startMinute: 540, breakMinutes: 60, annualLeaveDays: 20,
    };
    it('gives a part year its part', () => {
        expect(earnedLeaveByYear([terms], '2026-07-01', null, '2027-12-31')).toEqual([{ year: 2026, days: 10 }, { year: 2027, days: 20 }]);
    });
});
