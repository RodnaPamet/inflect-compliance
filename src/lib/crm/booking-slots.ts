/**
 * The times a booking schedule offers (Inflect Business P08.3b). Pure: no
 * clock, no I/O; every caller passes `now` and what is already taken.
 *
 * A schedule names a host, an IANA zone and weekly working hours in that
 * zone. A SLOT is a start on the schedule's step grid inside a window, whose
 * meeting (`durationMinutes` of real time) ends inside the same window, and
 * whose BLOCKED range (the meeting with its buffers either side) overlaps
 * nothing taken: a busy interval of the host's calendar or another
 * booking's blocked range. The database holds the same rule for bookings
 * (an exclusion constraint over the host's blocked ranges), so two holds of
 * one slot cannot both stand whatever this module answers.
 *
 * Wall time is the host's: "09:00 to 17:00" is read on each local day in
 * the schedule's zone, so it stays 09:00 to 17:00 across a daylight-saving
 * change. Two edges follow from that, both answered by refusing rather
 * than guessing:
 *
 *   - a start that falls in a spring-forward gap never happens, so it is not
 *     offered (Sofia's 03:00 to 04:00 on the last Sunday of March);
 *   - a start that happens twice in an autumn overlap is offered once, at
 *     the earlier instant, and a meeting must end by the EARLIER instant of
 *     the window's end and read no later than the end on the wall clock, so
 *     a meeting crossing either change never runs past the window.
 *
 * Notice and horizon are measured in real time from `now`.
 */
import { localDateOf, parseLocalDate, zonedTimeToUtc, type LocalDate } from '@/lib/tasks/deadline';

const MINUTE_MS = 60_000;
const DAY_MINUTES = 1440;

/** One working window: a weekday (Monday 1 to Sunday 7) and minutes of the day in the schedule's zone. */
export interface BookingWindow {
    weekday: number;
    startMinute: number;
    /** Exclusive; 1440 is midnight at the day's end. */
    endMinute: number;
}

export interface BookingRules {
    timeZone: string;
    durationMinutes: number;
    slotStepMinutes: number;
    bufferBeforeMinutes: number;
    bufferAfterMinutes: number;
    minimumNoticeMinutes: number;
    horizonDays: number;
    weeklyHours: readonly BookingWindow[];
    /** Local days the schedule offers nothing, `YYYY-MM-DD`. */
    closedDates: readonly LocalDate[];
}

/** A half-open interval already taken: [from, to). */
export interface TakenInterval {
    from: Date;
    to: Date;
}

export interface BookingSlot {
    startsAt: Date;
    endsAt: Date;
    blockedFrom: Date;
    blockedUntil: Date;
    /** The local day and wall time of the start, in the schedule's zone. */
    localDate: LocalDate;
    localTime: string;
}

/** The most windows a week may hold. */
export const BOOKING_WEEKLY_WINDOWS_MAX = 21;
/** The most closed days a schedule may list. */
export const BOOKING_CLOSED_DATES_MAX = 366;
/** The most days one listing of slots covers. */
export const BOOKING_SLOT_LISTING_DAYS_MAX = 14;

const isMultipleOf5 = (n: number) => Number.isInteger(n) && n % 5 === 0;

/**
 * Weekly hours as stored, checked: 1 to 21 windows, each on a weekday 1..7,
 * minutes on the 5-minute grid, start before end, end at most midnight, and
 * no two windows of one weekday overlapping. Null when anything fails.
 */
export function parseWeeklyHours(value: unknown): BookingWindow[] | null {
    if (!Array.isArray(value) || value.length < 1 || value.length > BOOKING_WEEKLY_WINDOWS_MAX) return null;
    const out: BookingWindow[] = [];
    for (const raw of value) {
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
        const keys = Object.keys(raw).sort().join(',');
        if (keys !== 'endMinute,startMinute,weekday') return null;
        const { weekday, startMinute, endMinute } = raw as Record<string, unknown>;
        if (typeof weekday !== 'number' || !Number.isInteger(weekday) || weekday < 1 || weekday > 7) return null;
        if (typeof startMinute !== 'number' || !isMultipleOf5(startMinute) || startMinute < 0) return null;
        if (typeof endMinute !== 'number' || !isMultipleOf5(endMinute) || endMinute > DAY_MINUTES) return null;
        if (endMinute <= startMinute) return null;
        out.push({ weekday, startMinute, endMinute });
    }
    out.sort((a, b) => a.weekday - b.weekday || a.startMinute - b.startMinute);
    for (let i = 1; i < out.length; i++) {
        const prev = out[i - 1];
        const cur = out[i];
        if (prev.weekday === cur.weekday && cur.startMinute < prev.endMinute) return null;
    }
    return out;
}

/** Closed days as stored, checked: at most 366 real `YYYY-MM-DD` days, none twice, in order. Null when anything fails. */
export function parseClosedDates(value: unknown): LocalDate[] | null {
    if (!Array.isArray(value) || value.length > BOOKING_CLOSED_DATES_MAX) return null;
    const seen = new Set<string>();
    for (const raw of value) {
        if (typeof raw !== 'string' || parseLocalDate(raw) === null || seen.has(raw)) return null;
        seen.add(raw);
    }
    return [...seen].sort();
}

/** The day after a local day. */
export function nextLocalDay(on: LocalDate): LocalDate {
    const p = parseLocalDate(on);
    if (!p) throw new RangeError(`Not a calendar day: ${on}`);
    return new Date(Date.UTC(p.year, p.month - 1, p.day + 1)).toISOString().slice(0, 10);
}

/** Monday 1 to Sunday 7. */
function weekdayOf(on: LocalDate): number {
    const p = parseLocalDate(on);
    if (!p) throw new RangeError(`Not a calendar day: ${on}`);
    const sundayZero = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
    return sundayZero === 0 ? 7 : sundayZero;
}

const timeFormatters = new Map<string, Intl.DateTimeFormat>();

/** Minutes past local midnight of an instant in a zone. */
function minuteOfDay(instant: Date, timeZone: string): number {
    let f = timeFormatters.get(timeZone);
    if (!f) {
        f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' });
        timeFormatters.set(timeZone, f);
    }
    const parts = f.formatToParts(instant);
    const hour = Number(parts.find((p) => p.type === 'hour')?.value);
    const minute = Number(parts.find((p) => p.type === 'minute')?.value);
    return hour * 60 + minute;
}

/** Minutes past the START of `on` that the wall clock reads at an instant: past 1440 on the next day, null further away. */
function wallMinutesFrom(on: LocalDate, instant: Date, timeZone: string): number | null {
    const day = localDateOf(instant, timeZone);
    if (day === on) return minuteOfDay(instant, timeZone);
    if (day === nextLocalDay(on)) return DAY_MINUTES + minuteOfDay(instant, timeZone);
    return null;
}

function wallInstant(on: LocalDate, minute: number, timeZone: string): Date {
    const p = parseLocalDate(on)!;
    return zonedTimeToUtc({ year: p.year, month: p.month, day: p.day, hour: Math.floor(minute / 60), minute: minute % 60 }, timeZone);
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** The meeting and blocked range of a start under a schedule's rules. */
export function bookingRangeOf(
    rules: Pick<BookingRules, 'durationMinutes' | 'bufferBeforeMinutes' | 'bufferAfterMinutes'>,
    startsAt: Date,
): { startsAt: Date; endsAt: Date; blockedFrom: Date; blockedUntil: Date } {
    const start = startsAt.getTime();
    const end = start + rules.durationMinutes * MINUTE_MS;
    return {
        startsAt: new Date(start),
        endsAt: new Date(end),
        blockedFrom: new Date(start - rules.bufferBeforeMinutes * MINUTE_MS),
        blockedUntil: new Date(end + rules.bufferAfterMinutes * MINUTE_MS),
    };
}

/**
 * Every start the working hours give on one local day, before notice,
 * horizon or anything taken: on the step grid from each window's start, not
 * in a gap, with the meeting ending inside the window.
 */
export function startsOnDay(rules: BookingRules, on: LocalDate): BookingSlot[] {
    if (rules.closedDates.includes(on)) return [];
    const weekday = weekdayOf(on);
    const out: BookingSlot[] = [];
    for (const w of rules.weeklyHours) {
        if (w.weekday !== weekday) continue;
        const windowEnd = wallInstant(on, w.endMinute, rules.timeZone).getTime();
        for (let m = w.startMinute; m < w.endMinute; m += rules.slotStepMinutes) {
            const start = wallInstant(on, m, rules.timeZone);
            // A wall time in a spring-forward gap never happens: the instant
            // zonedTimeToUtc gives for it reads as another time of day.
            if (localDateOf(start, rules.timeZone) !== on || minuteOfDay(start, rules.timeZone) !== m) continue;
            const range = bookingRangeOf(rules, start);
            if (range.endsAt.getTime() > windowEnd) continue;
            const endReading = wallMinutesFrom(on, range.endsAt, rules.timeZone);
            if (endReading === null || endReading > w.endMinute) continue;
            out.push({ ...range, localDate: on, localTime: `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}` });
        }
    }
    out.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
    return out;
}

/** Whether a start is inside the notice and horizon measured from now. */
export function withinNoticeAndHorizon(rules: BookingRules, startsAt: Date, now: Date): boolean {
    const t = startsAt.getTime();
    return t >= now.getTime() + rules.minimumNoticeMinutes * MINUTE_MS && t <= now.getTime() + rules.horizonDays * 1440 * MINUTE_MS;
}

/** Taken intervals merged into disjoint, ordered ones. */
function mergeTaken(taken: readonly TakenInterval[]): Array<[number, number]> {
    const sorted = taken
        .map((t) => [t.from.getTime(), t.to.getTime()] as [number, number])
        .filter(([a, b]) => b > a)
        .sort((x, y) => x[0] - y[0]);
    const merged: Array<[number, number]> = [];
    for (const iv of sorted) {
        const last = merged[merged.length - 1];
        if (last && iv[0] <= last[1]) last[1] = Math.max(last[1], iv[1]);
        else merged.push([iv[0], iv[1]]);
    }
    return merged;
}

/** Whether [from, to) overlaps any merged interval. */
function overlapsMerged(merged: ReadonlyArray<[number, number]>, from: number, to: number): boolean {
    let lo = 0;
    let hi = merged.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (merged[mid][1] <= from) lo = mid + 1;
        else hi = mid;
    }
    return lo < merged.length && merged[lo][0] < to;
}

/** Whether a blocked range overlaps anything taken. */
export function overlapsTaken(taken: readonly TakenInterval[], range: { blockedFrom: Date; blockedUntil: Date }): boolean {
    return overlapsMerged(mergeTaken(taken), range.blockedFrom.getTime(), range.blockedUntil.getTime());
}

/**
 * The slots offered over `days` local days from `fromDate`: every start of
 * the working hours inside the notice and horizon whose blocked range
 * overlaps nothing taken. At most 14 days.
 */
export function offeredSlots(
    rules: BookingRules,
    range: { fromDate: LocalDate; days: number },
    now: Date,
    taken: readonly TakenInterval[],
): BookingSlot[] {
    if (!Number.isInteger(range.days) || range.days < 1 || range.days > BOOKING_SLOT_LISTING_DAYS_MAX) {
        throw new RangeError(`List slots over 1 to ${BOOKING_SLOT_LISTING_DAYS_MAX} days.`);
    }
    const merged = mergeTaken(taken);
    const out: BookingSlot[] = [];
    let on = range.fromDate;
    for (let i = 0; i < range.days; i++) {
        for (const slot of startsOnDay(rules, on)) {
            if (!withinNoticeAndHorizon(rules, slot.startsAt, now)) continue;
            if (overlapsMerged(merged, slot.blockedFrom.getTime(), slot.blockedUntil.getTime())) continue;
            out.push(slot);
        }
        on = nextLocalDay(on);
    }
    return out;
}

/**
 * The slot a start names when the working hours offer it now, before
 * anything taken; null otherwise. A start the schedule never gives (off the
 * grid, outside the hours, in a gap, the later of two equal wall times) is
 * not a slot.
 */
export function offeredStart(rules: BookingRules, startsAt: Date, now: Date): BookingSlot | null {
    if (!withinNoticeAndHorizon(rules, startsAt, now)) return null;
    const on = localDateOf(startsAt, rules.timeZone);
    return startsOnDay(rules, on).find((s) => s.startsAt.getTime() === startsAt.getTime()) ?? null;
}

/** The local day an instant falls on in the schedule's zone. */
export function scheduleLocalDate(rules: Pick<BookingRules, 'timeZone'>, instant: Date): LocalDate {
    return localDateOf(instant, rules.timeZone);
}

/**
 * The local day and wall time an instant reads in a zone, for showing a
 * booking in its host's time rather than the reader's or UTC.
 */
export function wallClockOf(instant: Date, timeZone: string): { localDate: LocalDate; localTime: string } {
    const m = minuteOfDay(instant, timeZone);
    return { localDate: localDateOf(instant, timeZone), localTime: `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}` };
}
