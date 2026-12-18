/**
 * Working days in Bulgaria (Infleqt Audit 4Ud, decision 114).
 *
 * A working day is Monday to Friday and not a public holiday. The public
 * holidays are the Labour Code's (Art. 154): 1 January, 3 March, 1 May,
 * 6 May, 24 May, 6 September, 22 September, 24-26 December, and Good
 * Friday to Easter Monday of the Orthodox Easter. When one of the fixed
 * holidays falls on a Saturday or a Sunday, the first working day after it
 * is a holiday too (Art. 154(2)); Easter is not carried.
 *
 * Not counted: a day the Council of Ministers moves by decree (a working
 * Saturday in exchange for a bridge day). Those are announced a year at a
 * time; this table does not know them.
 *
 * Pure and dependency-free, so a client component may hold it. Days are
 * calendar days written `YYYY-MM-DD`, with no zone: whose "today" it is is
 * the caller's decision.
 */

export type CalendarDay = string;

const DAY_MS = 86_400_000;
/** The furthest apart two days are counted; beyond it the count is capped. */
export const WORKING_DAYS_SPAN_CAP_DAYS = 3_700;

/** The fixed holidays carried to the next working day, as MM-DD. */
const CARRIED_SINGLE_HOLIDAYS = ['01-01', '03-03', '05-01', '05-06', '05-24', '09-06', '09-22'] as const;
/** Christmas: each of its days on a weekend gives one working day after. */
const CHRISTMAS = ['12-24', '12-25', '12-26'] as const;

function dayNumber(day: CalendarDay): number {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
    if (!m) throw new RangeError(`Not a calendar day: ${day}`);
    const n = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (new Date(n).toISOString().slice(0, 10) !== day) throw new RangeError(`Not a calendar day: ${day}`);
    return n / DAY_MS;
}

function dayOf(n: number): CalendarDay {
    return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

function isWeekend(n: number): boolean {
    const wd = new Date(n * DAY_MS).getUTCDay();
    return wd === 0 || wd === 6;
}

/** The calendar day `days` after (or before, when negative) a day. */
export function addCalendarDays(day: CalendarDay, days: number): CalendarDay {
    return dayOf(dayNumber(day) + days);
}

/**
 * Orthodox Easter Sunday of a year (Gregorian calendar), by Meeus's Julian
 * computation plus the 13 days between the calendars, which holds from 1900
 * to 2099.
 */
export function orthodoxEaster(year: number): CalendarDay {
    if (!Number.isInteger(year) || year < 1900 || year > 2099) {
        throw new RangeError(`Orthodox Easter is computed for 1900-2099 only: ${year}`);
    }
    const a = year % 4;
    const b = year % 7;
    const c = year % 19;
    const d = (19 * c + 15) % 30;
    const e = (2 * a + 4 * b - d + 34) % 7;
    const month = Math.floor((d + e + 114) / 31);
    const day = ((d + e + 114) % 31) + 1;
    return dayOf(Date.UTC(year, month - 1, day) / DAY_MS + 13);
}

const holidayCache = new Map<number, ReadonlySet<CalendarDay>>();

/** Every public holiday of a year on which nobody works, carried days included. */
export function bulgarianHolidays(year: number): ReadonlySet<CalendarDay> {
    const cached = holidayCache.get(year);
    if (cached) return cached;
    const off = new Set<number>();
    const easter = dayNumber(orthodoxEaster(year));
    for (const shift of [-2, -1, 0, 1]) off.add(easter + shift);
    const fixed = [...CARRIED_SINGLE_HOLIDAYS, ...CHRISTMAS].map((md) => dayNumber(`${year}-${md}`));
    for (const n of fixed) off.add(n);
    // Each fixed holiday on a weekend gives the first working day after it
    // that is not already off. Christmas counts one per weekend day, so its
    // carries follow each other.
    const carries = fixed.filter(isWeekend).sort((x, y) => x - y);
    for (const from of carries) {
        let n = from + 1;
        while (isWeekend(n) || off.has(n)) n++;
        off.add(n);
    }
    const days = new Set([...off].map(dayOf));
    holidayCache.set(year, days);
    return days;
}

/** Whether people work on a day: a weekday that is not a public holiday. */
export function isWorkingDay(day: CalendarDay): boolean {
    const n = dayNumber(day);
    if (isWeekend(n)) return false;
    const year = new Date(n * DAY_MS).getUTCFullYear();
    if (year < 1900 || year > 2099) return true;
    return !bulgarianHolidays(year).has(day);
}

/**
 * The working days from one day to another: those after `from` up to and
 * including `to`, so a request due tomorrow (a working day) has 1 left and
 * one due today has 0. When `to` is before `from` the answer is the working
 * days it is late, as a negative number: due yesterday (a working day) is -1.
 * A span longer than `WORKING_DAYS_SPAN_CAP_DAYS` is counted that far only.
 */
export function workingDaysBetween(from: CalendarDay, to: CalendarDay): number {
    const a = dayNumber(from);
    const b = dayNumber(to);
    if (a === b) return 0;
    const sign = b > a ? 1 : -1;
    const [lo, hi] = b > a ? [a, b] : [b, a];
    const end = Math.min(hi, lo + WORKING_DAYS_SPAN_CAP_DAYS);
    let count = 0;
    for (let n = lo + 1; n <= end; n++) if (isWorkingDay(dayOf(n))) count++;
    return count === 0 ? 0 : sign * count;
}
