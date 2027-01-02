/**
 * Made-up people for the payroll tests (Inflect Business P23). July 2026 has
 * 23 working days (it starts on a Wednesday and has no public holiday) and
 * August 21.
 */
import { calculatePayslip } from '@/lib/erp/payroll/engine';
import { rulesetForPeriod } from '@/lib/erp/payroll/rulesets';
import {
    type ContractSegment,
    type PayComponentInput,
    type PayComponentKind,
    type PayrollEmployerProfile,
    type PayrollInput,
    type PayrollRuleset,
    type PayslipFigures,
} from '@/lib/erp/payroll/types';

export const JULY = '2026-07';
export const AUGUST = '2026-08';

/** Accident rate 0.5%; floors of 1,200.00 for group 1 and 800.00 for group 4; a night hour is 1.00. */
export const PROFILE: PayrollEmployerProfile = {
    economicActivityCode: '62.01',
    workAccidentBp: 50,
    occupationFloorsMinor: { '1': 120_000, '4': 80_000 },
    overtimeBp: 5_000,
    holidayBp: 10_000,
    nightPerHourMilli: 100_000,
};

export function rules(period: string): PayrollRuleset {
    const found = rulesetForPeriod(period);
    if (!found) throw new RangeError(`no rules for ${period}`);
    return found;
}

export const segment = (over: Partial<ContractSegment> = {}): ContractSegment => ({
    contractVersionId: 'v1', from: '2026-07-01', to: '2026-07-31', salaryMinor: 100_000, dailyMinutes: 480, scheduledDays: 23, absentDays: 0, ...over,
});

export const component = (kind: PayComponentKind, amountMinor: number, id = kind.toLowerCase()): PayComponentInput => ({ id, kind, label: `A ${id}`, amountMinor });

/** `n` whole eight-hour days. */
export const days = (n: number, minutes = 480) => ({ minutes: n * minutes, days: n });

/** A full July on 1,000.00 a month, group 4, born after 1959. */
export const july = (over: Partial<PayrollInput> = {}): PayrollInput => ({
    engine: 'payroll-engine/1',
    employmentId: 'e1',
    periodCode: JULY,
    worker: { kind: 'STANDARD', category: 'III', cohort: 'BORN_FROM_1960', occupationGroup: '4', payTermsId: 't1' },
    monthScheduledDays: 23,
    segments: [segment()],
    time: { REGULAR: days(23) },
    sickness: [],
    components: [],
    leaveDailyMinor: null,
    unusedLeaveDays: 0,
    ...over,
});

/** The same in August. */
export const august = (over: Partial<PayrollInput> = {}): PayrollInput =>
    july({
        periodCode: AUGUST,
        monthScheduledDays: 21,
        segments: [segment({ from: '2026-08-01', to: '2026-08-31', scheduledDays: 21 })],
        time: { REGULAR: days(21) },
        ...over,
    });

export const JANUARY = '2027-01';
/** The working days of 2027: its 261 week days less twelve of holiday. */
export const YEAR_DAYS_2027 = 249;

/** As `PROFILE`, held to 2027: activity 62 carries 0.4%, and the floors are those of its annex. */
export const PROFILE_2027: PayrollEmployerProfile = {
    economicActivityCode: '62.10',
    workAccidentBp: 40,
    occupationFloorsMinor: { '1': 99_600, '2': 87_900, '4': 76_200, '9': 66_000 },
    overtimeBp: 5_000,
    holidayBp: 10_000,
    nightPerHourMilli: 99_000,
};

/** A full January 2027, twenty working days, on 1,000.00 a month, group 4, born after 1959. Nothing is stated for tax reliefs. */
export const january = (over: Partial<PayrollInput> = {}): PayrollInput =>
    july({
        engine: 'payroll-engine/3',
        periodCode: JANUARY,
        monthScheduledDays: 20,
        yearScheduledDays: YEAR_DAYS_2027,
        segments: [segment({ from: '2027-01-01', to: '2027-01-31', scheduledDays: 20 })],
        time: { REGULAR: days(20) },
        reliefs: null,
        ...over,
    });

export function outcomeOf(input: PayrollInput, profile = PROFILE) {
    return calculatePayslip(input, rules(input.periodCode), profile);
}

export function figuresOf(input: PayrollInput, profile = PROFILE): PayslipFigures {
    const outcome = outcomeOf(input, profile);
    if (outcome.kind !== 'CALCULATED') throw new RangeError(`isolated: ${outcome.isolation}`);
    return outcome.figures;
}

export const lineOf = (figures: PayslipFigures, key: string) => figures.lines.find((l) => l.key === key)?.amountMinor;

/** `{ PENSIONS: [employer, employee], … }`. */
export const sides = (figures: Pick<PayslipFigures, 'funds'>) => Object.fromEntries(figures.funds.map((f) => [f.fund, [f.employerMinor, f.employeeMinor]]));

/** mulberry32: small, seeded, good enough for test inputs. */
export function random(seed: number) {
    let a = seed;
    const next = () => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const int = (from: number, to: number) => from + Math.floor(next() * (to - from + 1));
    return { int, chance: (p: number) => next() < p, pick: <T>(of: readonly T[]): T => of[int(0, of.length - 1)] };
}
