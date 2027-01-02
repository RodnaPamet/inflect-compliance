/**
 * The Labour Code's limits on overtime (Inflect Business P32.3). Pure.
 *
 * Overtime is forbidden but for the cases of КТ чл. 144, and чл. 146 limits it
 * in a year, a month, a week and two working days in a row. Overtime that was
 * WORKED is recorded and paid all the same (чл. 149 and 262): a limit passed
 * never takes an hour away from anybody. It is a finding, and the month waits
 * until somebody answers for it with a reason.
 *
 * A finding belongs to the day on which the limit was passed, so a week or a
 * year is answered for in one month alone. The limits are a person's, not a
 * contract's: whoever left and came back in the year goes on counting, and the
 * finding stands with the employment they worked that day under.
 *
 * Readings nobody has confirmed: the law gives each period one figure for day
 * and one for night work, and says nothing of both together. Here all the
 * overtime of a period is held to the day's figure and its night part to the
 * night's. Two working days in a row are two neighbouring days of the person's
 * own schedule, so Friday and Monday are, and overtime on a day of rest counts
 * for the week, the month and the year only.
 *
 * @module lib/erp/hr/labour-limits
 */
import { addCalendarDays, type CalendarDay } from '@/lib/working-days';
import { overtimeMinutes, type ShiftTimes } from './attendance';
import { isoWeekDay, isScheduledDay, versionInForce, type ContractTerms } from './contracts';

/** The first month whose overtime has to be answered for. Before it nobody was asked for a case or an order. */
export const LABOUR_LIMITS_FROM = '2027-01';

/** КТ чл. 146, ал. 1 to 3, in minutes. */
export const OVERTIME_YEAR_MINUTES = 150 * 60;
/** The most a collective agreement may allow (ал. 2). */
export const OVERTIME_YEAR_HOURS_MAX = 300;
export const OVERTIME_YEAR_HOURS = 150;
export const OVERTIME_LIMITS = {
    MONTH: 30 * 60, MONTH_NIGHT: 20 * 60,
    WEEK: 6 * 60, WEEK_NIGHT: 4 * 60,
    TWO_DAYS: 3 * 60, TWO_DAYS_NIGHT: 2 * 60,
} as const;

/** The cases of КТ чл. 144, by their number. */
export const OVERTIME_CASES = [1, 2, 3, 4, 5, 6, 7] as const;
export type OvertimeCase = (typeof OVERTIME_CASES)[number];
/** In these the limits of чл. 146, ал. 1 and 3 do not apply (ал. 4). */
export const isOutsideLimits = (overtimeCase: OvertimeCase | null): boolean => overtimeCase !== null && overtimeCase <= 4;

/**
 * What was stated about the people чл. 147 protects: none of them, somebody
 * who agreed in writing for this very case (НРВПО чл. 16), or somebody who may
 * not work overtime. Which group a person is in is never recorded.
 */
export const OVERTIME_PERSON_STATEMENTS = ['NOT_PROTECTED', 'AGREED_IN_WRITING', 'NOT_ALLOWED'] as const;
export type OvertimePersonStatement = (typeof OVERTIME_PERSON_STATEMENTS)[number];

export const OVERTIME_FINDING_CODES = [
    'CASE_NOT_RECORDED', // no case of чл. 144 on record
    'PERSON_NOT_ALLOWED', // чл. 147: under age, or stated so
    'YEAR', 'MONTH', 'MONTH_NIGHT', 'WEEK', 'WEEK_NIGHT', 'TWO_DAYS', 'TWO_DAYS_NIGHT',
] as const;
export type OvertimeFindingCode = (typeof OVERTIME_FINDING_CODES)[number];

export interface OvertimeFinding {
    readonly code: OvertimeFindingCode;
    /** The period held to the limit, or the shift's day twice. */
    readonly from: CalendarDay;
    readonly to: CalendarDay;
    /** The day the limit was passed on. */
    readonly day: CalendarDay;
    readonly minutes: number | null;
    readonly limitMinutes: number | null;
}

/** One shift's overtime, as the limits read it. */
export interface OvertimeWork {
    readonly day: CalendarDay;
    readonly minutes: number;
    readonly night: number;
    /** The contract has the person work on that day. */
    readonly workingDay: boolean;
    readonly overtimeCase: OvertimeCase | null;
    readonly person: OvertimePersonStatement | null;
}

export interface OvertimeShift extends ShiftTimes {
    readonly workedOn: CalendarDay;
    readonly overtimeMinutes: number;
}

export function overtimeWorkOf(
    shift: OvertimeShift, versions: readonly ContractTerms[], timeZone: string,
    stated: { readonly overtimeCase: OvertimeCase; readonly person: OvertimePersonStatement } | null,
): OvertimeWork {
    const terms = versionInForce(versions, shift.workedOn);
    return {
        day: shift.workedOn, minutes: shift.overtimeMinutes,
        night: overtimeMinutes(shift, shift.overtimeMinutes, timeZone, terms?.workDays ?? []).night,
        workingDay: terms !== null && isScheduledDay(terms, shift.workedOn),
        overtimeCase: stated?.overtimeCase ?? null, person: stated?.person ?? null,
    };
}

export interface OvertimeUse {
    readonly yearMinutes: number;
    readonly yearLimitMinutes: number;
    readonly monthMinutes: number;
    readonly monthNightMinutes: number;
    /** The month's heaviest week, and the heaviest two working days in a row. */
    readonly weekMinutes: number;
    readonly weekNightMinutes: number;
    readonly twoDaysMinutes: number;
    readonly twoDaysNightMinutes: number;
    /** Overtime of чл. 144, т. 1 to 4, which the limits leave out. */
    readonly outsideLimitsMinutes: number;
}

export interface OvertimeStanding {
    readonly use: OvertimeUse;
    readonly findings: readonly OvertimeFinding[];
}

/** Two weeks before the year: the week and the working day before 1 January may lie in December. */
export const overtimeReadFrom = (monthStartsOn: CalendarDay): CalendarDay => addCalendarDays(`${monthStartsOn.slice(0, 4)}-01-01`, -14);

const mondayOf = (day: CalendarDay) => addCalendarDays(day, 1 - isoWeekDay(day));

/** The working day of the person's schedule before a day, under any of their contracts, looking back two weeks at most. */
function workingDayBefore(contracts: ReadonlyArray<readonly ContractTerms[]>, day: CalendarDay): CalendarDay | null {
    for (let back = 1; back <= 14; back++) {
        const d = addCalendarDays(day, 0 - back);
        for (const versions of contracts) {
            const terms = versionInForce(versions, d);
            if (terms && isScheduledDay(terms, d)) return d;
        }
    }
    return null;
}

/** One employment's overtime in a month against every limit. `work` begins at `overtimeReadFrom` and runs through the month or past it. */
export function overtimeStanding(input: {
    readonly month: { readonly startsOn: CalendarDay; readonly endsOn: CalendarDay };
    readonly work: readonly OvertimeWork[];
    /** What the same person worked over under their other employments with this employer. */
    readonly elsewhere?: ReadonlyArray<{ readonly versions: readonly ContractTerms[]; readonly work: readonly OvertimeWork[] }>;
    readonly versions: readonly ContractTerms[];
    readonly yearLimitMinutes: number;
    /** The day the person turns 18, when ERP knows a later one than the month's start. */
    readonly adultFrom: CalendarDay | null;
}): OvertimeStanding {
    const { month, versions, yearLimitMinutes, elsewhere = [] } = input;
    const contracts = [versions, ...elsewhere.map((e) => e.versions)];
    const findings: OvertimeFinding[] = [];
    const inMonth = (day: CalendarDay) => day >= month.startsOn && day <= month.endsOn;
    const worked = (w: OvertimeWork) => w.minutes > 0 && w.day <= month.endsOn;
    const byDay = (a: OvertimeWork, b: OvertimeWork) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0);
    const own = input.work.filter((w) => worked(w) && inMonth(w.day)).sort(byDay);
    const ownDays = new Set(own.map((w) => w.day));
    const work = [...input.work, ...elsewhere.flatMap((e) => e.work)].filter(worked).sort(byDay);
    for (const w of own) {
        const about = { from: w.day, to: w.day, day: w.day, minutes: w.minutes, limitMinutes: null };
        if (w.overtimeCase === null) findings.push({ code: 'CASE_NOT_RECORDED', ...about });
        if (w.person === 'NOT_ALLOWED' || (input.adultFrom !== null && w.day < input.adultFrom)) findings.push({ code: 'PERSON_NOT_ALLOWED', ...about });
    }

    const counted = work.filter((w) => !isOutsideLimits(w.overtimeCase));
    /** A period's use, and a finding on the day it passed a limit, when that day is in the month. */
    const hold = (code: OvertimeFindingCode, from: CalendarDay, to: CalendarDay, limitMinutes: number, of: readonly OvertimeWork[], units: (w: OvertimeWork) => number): number => {
        let minutes = 0;
        let passedOn: CalendarDay | null = null;
        for (const w of of) {
            minutes += units(w);
            if (passedOn === null && minutes > limitMinutes) passedOn = w.day;
        }
        if (passedOn !== null && ownDays.has(passedOn)) findings.push({ code, from, to, day: passedOn, minutes, limitMinutes });
        return minutes;
    };
    const both = (code: 'MONTH' | 'WEEK' | 'TWO_DAYS', from: CalendarDay, to: CalendarDay, of: readonly OvertimeWork[]) => {
        const night = hold(`${code}_NIGHT`, from, to, OVERTIME_LIMITS[`${code}_NIGHT`], of, (w) => w.night);
        return { minutes: hold(code, from, to, OVERTIME_LIMITS[code], of, (w) => w.minutes), night };
    };
    const within = (from: CalendarDay, to: CalendarDay) => counted.filter((w) => w.day >= from && w.day <= to);

    const year = month.startsOn.slice(0, 4);
    const yearMinutes = hold('YEAR', `${year}-01-01`, `${year}-12-31`, yearLimitMinutes, within(`${year}-01-01`, `${year}-12-31`), (w) => w.minutes);
    const ofMonth = within(month.startsOn, month.endsOn);
    const ofTheMonth = both('MONTH', month.startsOn, month.endsOn, ofMonth);
    const weeks = [...new Set(ofMonth.map((w) => mondayOf(w.day)))].map((monday) => {
        const sunday = addCalendarDays(monday, 6);
        return both('WEEK', monday, sunday, within(monday, sunday));
    });
    const pairs = [...new Set(ofMonth.filter((w) => w.workingDay && ownDays.has(w.day)).map((w) => w.day))].map((day) => {
        const before = workingDayBefore(contracts, day) ?? day;
        return both('TWO_DAYS', before, day, counted.filter((w) => w.workingDay && (w.day === day || w.day === before)));
    });
    const most = (of: ReadonlyArray<{ minutes: number; night: number }>, units: 'minutes' | 'night') => Math.max(0, ...of.map((o) => o[units]));
    return {
        use: {
            yearMinutes, yearLimitMinutes, monthMinutes: ofTheMonth.minutes, monthNightMinutes: ofTheMonth.night,
            weekMinutes: most(weeks, 'minutes'), weekNightMinutes: most(weeks, 'night'),
            twoDaysMinutes: most(pairs, 'minutes'), twoDaysNightMinutes: most(pairs, 'night'),
            outsideLimitsMinutes: work.filter((w) => inMonth(w.day) && isOutsideLimits(w.overtimeCase)).reduce((n, w) => n + w.minutes, 0),
        },
        findings: findings.sort((a, b) => (a.day === b.day ? OVERTIME_FINDING_CODES.indexOf(a.code) - OVERTIME_FINDING_CODES.indexOf(b.code) : a.day < b.day ? -1 : 1)),
    };
}

/** The day somebody turns 18. */
export const adultOn = (bornOn: CalendarDay): CalendarDay => {
    const d = new Date(`${bornOn}T00:00:00Z`);
    d.setUTCFullYear(d.getUTCFullYear() + 18);
    return d.toISOString().slice(0, 10);
};
