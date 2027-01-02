/**
 * What a worked shift comes to (Inflect Business P22.3). Pure.
 *
 * A shift belongs to the local day it starts, in the employment's zone, and
 * its minutes are elapsed time, so the hour a clock change adds or drops is
 * counted as it was worked. REGULAR and OVERTIME share the worked minutes
 * between them; NIGHT and HOLIDAY are the part of the same minutes that also
 * earns a supplement, never extra time.
 *
 * Assumptions for the HR lead to confirm, because the shift records no clock
 * time for its break: a break comes off the day minutes first, then the night
 * ones; and work on a day the contract leaves free is all overtime.
 *
 * @module lib/erp/hr/attendance
 */
import { localDateOf, startOfLocalDay, zonedTimeToUtc, parseLocalDate } from '@/lib/tasks/deadline';
import { addCalendarDays, type CalendarDay } from '@/lib/working-days';
import { isoWeekDay, isPublicHoliday, type ContractTerms } from './contracts';

/** Night work: 22:00 to 06:00, local time. */
export const NIGHT_STARTS_AT = 22;
export const NIGHT_ENDS_AT = 6;

const MINUTE_MS = 60_000;

export interface ShiftTimes {
    readonly startsAt: Date;
    readonly endsAt: Date;
    readonly breakMinutes: number;
}

export interface ShiftMinutes {
    readonly worked: number;
    readonly regular: number;
    readonly overtime: number;
    readonly night: number;
    readonly holiday: number;
}

/** The instant a local day and minute name in a zone. */
export function localInstant(day: CalendarDay, minuteOfDay: number, timeZone: string): Date {
    const d = parseLocalDate(day);
    if (!d) throw new RangeError('not a calendar day');
    return zonedTimeToUtc({ ...d, hour: Math.floor(minuteOfDay / 60), minute: minuteOfDay % 60 }, timeZone);
}

/** The bounds of a day and of its night. A year of an employer's shifts asks for the same few hundred over and over, and each costs several readings of the zone. */
interface DayBounds { readonly startsAt: Date; readonly nightFrom: Date; readonly nightTo: Date }
const BOUNDS_KEPT = 2_000;
const boundsKept = new Map<string, DayBounds>();
function dayBounds(day: CalendarDay, timeZone: string): DayBounds {
    const key = `${timeZone}:${day}`;
    const known = boundsKept.get(key);
    if (known) return known;
    const bounds = {
        startsAt: startOfLocalDay(day, timeZone), nightFrom: localInstant(day, NIGHT_STARTS_AT * 60, timeZone), nightTo: localInstant(day, NIGHT_ENDS_AT * 60, timeZone),
    };
    if (boundsKept.size >= BOUNDS_KEPT) boundsKept.clear();
    boundsKept.set(key, bounds);
    return bounds;
}

/** The local day a shift belongs to. */
export function shiftDay(startsAt: Date, timeZone: string): CalendarDay {
    return localDateOf(startsAt, timeZone);
}

function overlapMinutes(a: Date, b: Date, c: Date, d: Date): number {
    return Math.max(0, Math.round((Math.min(b.getTime(), d.getTime()) - Math.max(a.getTime(), c.getTime())) / MINUTE_MS));
}

/** Minutes between two instants, less the break. */
export function workedMinutes(shift: ShiftTimes): number {
    return Math.round((shift.endsAt.getTime() - shift.startsAt.getTime()) / MINUTE_MS) - shift.breakMinutes;
}

/** Worked minutes past what the contract asks of that day. */
export function overtimeOf(worked: number, terms: Pick<ContractTerms, 'workDays' | 'dailyMinutes'>, day: CalendarDay): number {
    return Math.max(0, worked - (terms.workDays.includes(isoWeekDay(day)) ? terms.dailyMinutes : 0));
}

/** A shift's minutes by what they earn. `overtime` is the figure fixed when it was recorded. */
export function shiftMinutes(shift: ShiftTimes, overtime: number, timeZone: string): ShiftMinutes {
    const worked = workedMinutes(shift);
    const first = shiftDay(shift.startsAt, timeZone);
    let night = 0;
    let holiday = 0;
    // A shift is at most a day long: it touches its own day, the next, and
    // the night that began the evening before.
    for (const day of [addCalendarDays(first, -1), first, addCalendarDays(first, 1)]) {
        const next = addCalendarDays(day, 1);
        const of = dayBounds(day, timeZone);
        const after = dayBounds(next, timeZone);
        night += overlapMinutes(shift.startsAt, shift.endsAt, of.nightFrom, after.nightTo);
        if (isPublicHoliday(day)) holiday += overlapMinutes(shift.startsAt, shift.endsAt, of.startsAt, after.startsAt);
    }
    return {
        worked,
        regular: worked - overtime,
        overtime,
        night: Math.min(night, worked),
        holiday: Math.min(holiday, worked),
    };
}

/** A shift's overtime by the day it fell on, and the part of it at night. The first three add up to it. */
export interface OvertimeMinutes {
    readonly workingDay: number;
    readonly restDay: number;
    readonly holiday: number;
    readonly night: number;
}

/**
 * When a shift's overtime was worked: the whole shift when all of it is
 * overtime, else its last minutes. The shift records no clock time for its
 * break, so the break is never inside the end of the day.
 */
export function overtimeSpan(shift: ShiftTimes, overtime: number): { readonly from: Date; readonly to: Date } {
    const all = overtime >= workedMinutes(shift);
    return { from: all ? shift.startsAt : new Date(shift.endsAt.getTime() - overtime * MINUTE_MS), to: shift.endsAt };
}

/**
 * Overtime by what it earns (Labour Code art. 262(1)): each minute by the
 * local day it was worked on. A public holiday on a rest day is a holiday.
 */
export function overtimeMinutes(shift: ShiftTimes, overtime: number, timeZone: string, workDays: readonly number[]): OvertimeMinutes {
    if (overtime <= 0) return { workingDay: 0, restDay: 0, holiday: 0, night: 0 };
    const { from, to } = overtimeSpan(shift, overtime);
    const first = shiftDay(from, timeZone);
    let holiday = 0;
    let restDay = 0;
    let night = 0;
    for (const day of [addCalendarDays(first, -1), first, addCalendarDays(first, 1)]) {
        const of = dayBounds(day, timeZone);
        const after = dayBounds(addCalendarDays(day, 1), timeZone);
        const minutes = overlapMinutes(from, to, of.startsAt, after.startsAt);
        if (isPublicHoliday(day)) holiday += minutes;
        else if (!workDays.includes(isoWeekDay(day))) restDay += minutes;
        night += overlapMinutes(from, to, of.nightFrom, after.nightTo);
    }
    holiday = Math.min(holiday, overtime);
    restDay = Math.min(restDay, overtime - holiday);
    return { workingDay: overtime - holiday - restDay, restDay, holiday, night: Math.min(night, overtime) };
}

/** The shift the contract plans on a day. */
export function plannedShift(terms: ContractTerms, day: CalendarDay, timeZone: string): ShiftTimes {
    const startsAt = localInstant(day, terms.startMinute, timeZone);
    return {
        startsAt,
        endsAt: new Date(startsAt.getTime() + (terms.dailyMinutes + terms.breakMinutes) * MINUTE_MS),
        breakMinutes: terms.breakMinutes,
    };
}
