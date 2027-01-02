/**
 * Which year's leave a person has left, and when it lapses (Inflect Business
 * P32.3). Pure.
 *
 * Leave is given for a calendar year. The right to use it lapses two years
 * after the end of that year (КТ чл. 176а, ал. 1); leave postponed under
 * чл. 176, ал. 1 lapses two years after the end of the year in which the
 * reason fell away (ал. 2), and not before somebody says which year that was.
 * The ledger says when leave was taken and never of which year, so the days
 * that would lapse first go first. Nothing here is stored: a ledger entry is never
 * rewritten, and what lapsed is worked out each time.
 *
 * Readings nobody has confirmed: the days that lapse first go first, then the
 * older year, and days whose reason still stands last; leave begun before the days lapsed uses them;
 * days brought in without their years are taken for the last year they can be
 * from, so none lapses too early.
 *
 * @module lib/erp/hr/leave-years
 */
import { addCalendarDays, type CalendarDay } from '@/lib/working-days';
import type { YearDays } from './leave';

/** Full calendar years after which leave lapses. */
const YEARS_TO_LAPSE = 2;
/** Leave of a year is used within this part of the next one (КТ чл. 176, ал. 2). */
const NEXT_YEAR_BY = '06-30';
/** Months of service before leave may be used in a first job (КТ чл. 155, ал. 2, as in force). */
export const SERVICE_MONTHS_FOR_LEAVE = 4;

/** Why leave is used in a later year (КТ чл. 176, ал. 1): the employer's work, another leave, or the person's own wish. */
export const LEAVE_POSTPONED_FOR = ['EMPLOYER', 'OTHER_LEAVE', 'OWN_WISH'] as const;
export type LeavePostponedFor = (typeof LEAVE_POSTPONED_FOR)[number];

export interface PostponedLeave extends YearDays {
    /** The year the reason fell away; null while it still stands, and then the days do not lapse. */
    readonly reasonEndedIn: number | null;
}

export interface LeaveTaken {
    /** Working days taken; below zero gives back. */
    readonly days: number;
    readonly startsOn: CalendarDay;
    /** The ledger's day: the leave's last one. */
    readonly endsOn: CalendarDay;
}

export interface LeaveYearsInput {
    readonly earned: readonly YearDays[];
    readonly opening: {
        readonly days: number;
        readonly asOf: CalendarDay;
        /** The years they are from, adding up to `days`; null when nobody said. */
        readonly years: readonly YearDays[] | null;
    } | null;
    readonly taken: readonly LeaveTaken[];
    readonly postponed: readonly PostponedLeave[];
    readonly through: CalendarDay;
}

export interface LeaveYear {
    readonly year: number;
    readonly given: number;
    readonly taken: number;
    /** Of `taken`, the days used in the year itself. */
    readonly takenInYear: number;
    readonly postponed: number;
    readonly lapsed: number;
    readonly left: number;
    /** The last day the days still left may be used, the earliest when they differ; null while a postponement stands or nothing is left. */
    readonly lapsesAfter: CalendarDay | null;
}

export interface LeaveYears {
    readonly years: readonly LeaveYear[];
    /** What has lapsed by `through`. */
    readonly lapsed: number;
    /** Given, less taken and lapsed: below zero when more was taken than was ever given. */
    readonly available: number;
    readonly openingYearsStated: boolean;
}

/** The last day leave of a year may be used when it was not postponed. */
export const leaveLapsesAfter = (year: number): CalendarDay => `${year + YEARS_TO_LAPSE}-12-31`;

interface Part {
    readonly year: number;
    readonly postponed: boolean;
    readonly lapsesAfter: CalendarDay | null;
    given: number;
    taken: number;
    takenInYear: number;
}
const open = (p: Part) => p.given - p.taken;
const yearOf = (day: CalendarDay) => Number(day.slice(0, 4));

function partsOf(input: LeaveYearsInput): Part[] {
    const given = new Map<number, number>();
    const add = (y: YearDays) => given.set(y.year, (given.get(y.year) ?? 0) + y.days);
    input.earned.forEach(add);
    if (input.opening) {
        // What is counted on a day was earned before it.
        const last = yearOf(addCalendarDays(input.opening.asOf, -1));
        (input.opening.years ?? [{ year: last, days: input.opening.days }]).forEach(add);
    }
    return [...given].sort(([a], [b]) => a - b).flatMap(([year, days]): Part[] => {
        const part = { year, taken: 0, takenInYear: 0 };
        let rest = days;
        const later = input.postponed.filter((p) => p.year === year).map((p): Part => {
            const moved = Math.min(rest, p.days);
            rest -= moved;
            return { ...part, given: moved, postponed: true, lapsesAfter: p.reasonEndedIn === null ? null : leaveLapsesAfter(Math.max(year, p.reasonEndedIn)) };
        });
        return [{ ...part, given: rest, postponed: false, lapsesAfter: leaveLapsesAfter(year) }, ...later];
    });
}

/** The leave of each year through a day. */
export function leaveYears(input: LeaveYearsInput): LeaveYears {
    const parts = partsOf(input);
    const lapse = (p: Part) => p.lapsesAfter ?? '9999-12-31';
    const soonest = [...parts].sort((a, b) => (lapse(a) === lapse(b) ? a.year - b.year : lapse(a) < lapse(b) ? -1 : 1));
    // A leave taken and given back carries the same days twice: together they are nothing.
    const byLeave = Map.groupBy(input.taken.filter((t) => t.endsOn <= input.through), (t) => `${t.endsOn}:${t.startsOn}`);
    let uncovered = 0;
    for (const [, moves] of [...byLeave].sort(([a], [b]) => (a < b ? -1 : 1))) {
        const [leave] = moves;
        const { endsOn } = leave;
        let days = moves.reduce((n, t) => n + t.days, 0);
        const usable = (p: Part) => p.lapsesAfter === null || leave.startsOn <= p.lapsesAfter;
        // Leave taken ahead is taken from the years that follow.
        for (const p of [...soonest.filter((x) => x.year <= yearOf(endsOn)), ...soonest.filter((x) => x.year > yearOf(endsOn))]) {
            if (days <= 0) break;
            if (!usable(p)) continue;
            const used = Math.min(days, open(p));
            p.taken += used;
            if (p.year === yearOf(endsOn)) p.takenInYear += used;
            days -= used;
        }
        uncovered += days;
    }
    const gone = (p: Part) => p.lapsesAfter !== null && p.lapsesAfter < input.through;
    const sum = (of: readonly Part[], value: (p: Part) => number) => of.reduce((n, p) => n + value(p), 0);
    const years = [...Map.groupBy(parts, (p) => p.year)].map(([year, of]): LeaveYear => {
        const left = of.filter((p) => !gone(p) && open(p) > 0);
        const ends = left.map((p) => p.lapsesAfter).filter((d): d is string => d !== null).sort();
        return {
            year, given: sum(of, (p) => p.given), taken: sum(of, (p) => p.taken), takenInYear: sum(of, (p) => p.takenInYear),
            postponed: sum(of.filter((p) => p.postponed), (p) => p.given), lapsed: sum(of.filter(gone), open), left: sum(left, open), lapsesAfter: ends[0] ?? null,
        };
    });
    const lapsed = years.reduce((n, y) => n + y.lapsed, 0);
    return {
        years, lapsed, available: years.reduce((n, y) => n + y.left, 0) - uncovered,
        openingYearsStated: input.opening === null || input.opening.days === 0 || input.opening.years !== null,
    };
}

/** What somebody should know about a person's leave that stops nothing. */
export const LEAVE_NOTICE_CODES = [
    'LAPSES_THIS_YEAR', // days that lapse at the end of this year
    'USE_BY_JUNE', // last year's days, to be used within six months (чл. 176, ал. 2)
    'PAST_JUNE', // the six months are over and days are left
    'HALF_NOT_USED', // less than half of last year's leave was used in it (чл. 173, ал. 5)
    'OPENING_YEARS_NOT_STATED', // nobody said which years the days brought in are from
    'SERVICE_NOT_STATED', // leave in the first months, and nobody said whether this is a first job (чл. 155, ал. 2)
] as const;
export type LeaveNoticeCode = (typeof LEAVE_NOTICE_CODES)[number];

export interface LeaveNotice {
    readonly code: LeaveNoticeCode;
    readonly year: number | null;
    readonly days: number | null;
    readonly day: CalendarDay | null;
}

/** The notices of a balance as it stands today. */
export function leaveNotices(
    standing: LeaveYears,
    today: CalendarDay,
    /** Before this year ERP knows nothing of what was taken. */
    firstWholeYear: number,
    service: { readonly stated: boolean; readonly startOn: CalendarDay },
): LeaveNotice[] {
    const now = yearOf(today);
    const found: LeaveNotice[] = [];
    for (const y of standing.years) {
        if (y.left > 0 && y.lapsesAfter !== null && yearOf(y.lapsesAfter) === now) {
            found.push({ code: 'LAPSES_THIS_YEAR', year: y.year, days: y.left, day: y.lapsesAfter });
        }
        if (y.left > 0 && y.year < now) {
            const by = `${y.year + 1}-${NEXT_YEAR_BY}`;
            found.push({ code: today <= by ? 'USE_BY_JUNE' : 'PAST_JUNE', year: y.year, days: y.left, day: by });
        }
        if (y.year === now - 1 && y.year >= firstWholeYear && y.takenInYear * 2 < y.given) {
            found.push({ code: 'HALF_NOT_USED', year: y.year, days: Math.ceil(y.given / 2) - y.takenInYear, day: null });
        }
    }
    if (!standing.openingYearsStated) found.push({ code: 'OPENING_YEARS_NOT_STATED', year: null, days: null, day: null });
    const from = serviceReachedOn(service.startOn, 0);
    if (!service.stated && today < from) found.push({ code: 'SERVICE_NOT_STATED', year: null, days: null, day: from });
    return found;
}

/** The first day leave may be used: four months of service, counted from the start less the whole months brought in. */
export function serviceReachedOn(startOn: CalendarDay, monthsBefore: number): CalendarDay {
    const months = Math.max(0, SERVICE_MONTHS_FOR_LEAVE - monthsBefore);
    const [y, m, d] = startOn.split('-').map(Number);
    const lastOfMonth = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
    return new Date(Date.UTC(y, m - 1 + months, Math.min(d, lastOfMonth))).toISOString().slice(0, 10);
}
