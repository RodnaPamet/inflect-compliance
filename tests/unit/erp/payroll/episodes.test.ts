/**
 * Spells of sickness across certificates and months (Inflect Business P23.2).
 * 2026-07-31 is a Friday; 2026-09-22 is a public holiday (a Tuesday).
 */
import type { ContractTerms } from '@/lib/erp/hr/contracts';
import { sicknessEpisodesForMonth, sicknessSpells, type SicknessCertificate, type SicknessMonth } from '@/lib/erp/payroll/episodes';

const terms: ContractTerms = {
    id: 'v1', revision: 1, changeKind: 'INITIAL', correctsVersionId: null, effectiveFrom: '2026-01-01', termEndsOn: null,
    workDays: [1, 2, 3, 4, 5], dailyMinutes: 480, startMinute: 540, breakMinutes: 60, annualLeaveDays: 20,
};
/** What July agreed. */
const AGREED = { monthlyMinor: 210_000, scheduledDays: 23 };
const note = (id: string, startsOn: string, endsOn: string): SicknessCertificate => ({ id, startsOn, endsOn });
const month = (code: '2026-07' | '2026-08' | '2026-09', certificates: readonly SicknessCertificate[], over: Partial<SicknessMonth> = {}) =>
    sicknessEpisodesForMonth({
        startsOn: `${code}-01`, endsOn: code === '2026-09' ? '2026-09-30' : `${code}-31`, certificates, versions: [terms],
        employedFrom: '2026-01-01', employedTo: null, employerSickDays: 2, dailyGrossOfMonth: (m) => (m === '2026-07' ? 11_000 : null),
        agreedMonthOn: (day) => (day.startsWith('2026-07') ? AGREED : null), ...over,
    });

describe('spells', () => {
    it('joins a certificate that starts the day after, or overlaps, in any order', () => {
        expect(sicknessSpells([note('c', '2026-08-04', '2026-08-06'), note('a', '2026-07-30', '2026-07-31'), note('b', '2026-08-01', '2026-08-05')])).toEqual([
            { absenceIds: ['a', 'b', 'c'], onsetOn: '2026-07-30', endsOn: '2026-08-06' },
        ]);
    });

    it('keeps a shorter overlapping one inside, and a gap of a day apart', () => {
        expect(sicknessSpells([note('a', '2026-07-01', '2026-07-10'), note('b', '2026-07-02', '2026-07-03'), note('c', '2026-07-12', '2026-07-13')])).toEqual([
            { absenceIds: ['a', 'b'], onsetOn: '2026-07-01', endsOn: '2026-07-10' },
            { absenceIds: ['c'], onsetOn: '2026-07-12', endsOn: '2026-07-13' },
        ]);
        expect(sicknessSpells([])).toEqual([]);
    });
});

describe('a month', () => {
    it('never starts the two employer days again on the first of the next month', () => {
        const notes = [note('a', '2026-07-30', '2026-07-31'), note('b', '2026-08-01', '2026-08-05')];
        // Thursday and Friday are the employer's; Monday to Wednesday the fund's
        expect(month('2026-07', notes)).toEqual([{ absenceIds: ['a', 'b'], onsetOn: '2026-07-30', employerDays: 2, fundDays: 0, onsetMonthDailyGrossMinor: null, onsetMonthAgreed: null }]);
        expect(month('2026-08', notes)).toEqual([{ absenceIds: ['a', 'b'], onsetOn: '2026-07-30', employerDays: 0, fundDays: 3, onsetMonthDailyGrossMinor: 11_000, onsetMonthAgreed: AGREED }]);
    });

    it('carries one employer day over the boundary', () => {
        const notes = [note('a', '2026-07-31', '2026-07-31'), note('b', '2026-08-01', '2026-08-05')];
        expect(month('2026-07', notes)[0]).toMatchObject({ employerDays: 1, fundDays: 0 });
        expect(month('2026-08', notes)[0]).toMatchObject({ employerDays: 1, fundDays: 2, onsetMonthDailyGrossMinor: 11_000, onsetMonthAgreed: AGREED });
    });

    it('starts them again after a break', () => {
        const notes = [note('a', '2026-07-29', '2026-07-31'), note('b', '2026-08-03', '2026-08-05')];
        expect(month('2026-08', notes)).toEqual([{ absenceIds: ['b'], onsetOn: '2026-08-03', employerDays: 2, fundDays: 1, onsetMonthDailyGrossMinor: null, onsetMonthAgreed: null }]);
    });

    it('counts scheduled days only: no weekend and no public holiday', () => {
        // Sat 19 to Thu 24 September: Mon 21, (Tue 22 is a holiday), Wed 23, Thu 24
        expect(month('2026-09', [note('a', '2026-09-19', '2026-09-24')])[0]).toMatchObject({ employerDays: 2, fundDays: 1 });
    });

    it('leaves out a spell with no scheduled day, and stops at the end of the employment', () => {
        expect(month('2026-08', [note('a', '2026-08-01', '2026-08-02')])).toEqual([]);
        expect(month('2026-08', [note('a', '2026-08-03', '2026-08-14')], { employedTo: '2026-08-05' })[0]).toMatchObject({ employerDays: 2, fundDays: 1 });
        expect(month('2026-08', [note('a', '2026-07-01', '2026-07-02'), note('b', '2026-09-01', '2026-09-02')])).toEqual([]);
    });

    it('passes on that the month it began in is unknown', () => {
        expect(month('2026-08', [note('a', '2026-07-31', '2026-08-05')], { dailyGrossOfMonth: () => null, agreedMonthOn: () => null })[0]).toMatchObject({ onsetMonthDailyGrossMinor: null, onsetMonthAgreed: null });
    });
});
