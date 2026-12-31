/**
 * When a rule on a date or on a schedule fires (Islestone module A36a;
 * Islestone's `domain/automation/date-triggers.ts` and `recurring.ts`, sub-phase
 * 5.1d, same licensor; its owner decisions 620, 632 and 633). Pure: no database,
 * no clock.
 *
 * **A date trigger** fires on the entity's date plus the rule's days. An
 * entity's date is a day and is never read in a time zone. The nightly sweep
 * takes the dates that fire today or fired yesterday, so one missed night is
 * made up; the event's key is the entity and its own date, so neither a second
 * sweep nor the catch-up fires a rule twice for one date, and a date that moves
 * fires again.
 *
 * **A recurring rule** fires at a local time on some days, both read on the
 * rule's own working calendar. A time a clock change skips (02:30 on a spring
 * night) is the next quarter hour there is; one that comes twice (an autumn
 * night) is the first. A sweep that was down makes up the latest time it
 * missed, if that is within 24 hours.
 */
import { minuteOfDay, type RecurringSchedule } from '@/lib/pm/automation/schedule';

import { fromEpochDay, isoWeekday, isWorkingDay, todayIn, toEpochDay, type CompiledCalendar, type EpochDay } from './schedule/calendar';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

// ─── Dates ────────────────────────────────────────────────────────────────

/** Days before today whose fires are still made up. */
const DATE_CATCH_UP_DAYS = 1;

/** The entity dates, both ends included, that fire today or within the catch-up. */
export function datesFiringBy(today: EpochDay, offsetDays: number): { from: EpochDay; to: EpochDay } {
    return { from: today - DATE_CATCH_UP_DAYS - offsetDays, to: today - offsetDays };
}

/** What a date trigger's event says of the date, and its key. */
export function dateFire(entityId: string, date: Date | string, offsetDays: number): { stableKey: string; data: { date: string; offsetDays: number; fireDay: string } } {
    const day = toEpochDay(date);
    return { stableKey: `${entityId}:${fromEpochDay(day)}`, data: { date: fromEpochDay(day), offsetDays, fireDay: fromEpochDay(day + offsetDays) } };
}

// ─── Schedules ────────────────────────────────────────────────────────────

/** Every schedule matches a day within 31; past this many the search ends. */
const SEARCH_DAYS = 400;
/** How late a missed time is still made up. */
export const RECURRING_CATCH_UP_MS = DAY_MS;

/** The calendar a schedule is read on: its zone, and what "every working day" counts. */
export interface ScheduleCalendar {
    timeZone: string;
    compiled: CompiledCalendar;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

/** What the clock in `timeZone` reads at an instant, as the same digits in UTC. */
function wallClock(timeZone: string, instant: number): number {
    let f = formatters.get(timeZone);
    if (!f) {
        f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
        formatters.set(timeZone, f);
    }
    const parts = f.formatToParts(new Date(instant));
    const n = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? 0);
    return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour') % 24, n('minute'), n('second'));
}

/** The first instant the clock in `timeZone` reads `minute` on `day`; `null` when a clock change skips it. */
function instantOf(timeZone: string, day: EpochDay, minute: number): number | null {
    const wall = day * DAY_MS + minute * MINUTE_MS;
    // A zone's offset changes at most once in a few hours, so those twelve hours either side cover both readings of a repeated hour.
    const readings = [wall - DAY_MS / 2, wall, wall + DAY_MS / 2].map((probe) => wall - (wallClock(timeZone, probe) - probe)).filter((at) => wallClock(timeZone, at) === wall);
    return readings.length > 0 ? Math.min(...readings) : null;
}

/** When a schedule fires on a day it names: at its time, or at the next quarter hour there is. */
function fireOn(timeZone: string, day: EpochDay, minute: number): number | null {
    for (let m = minute; m < 24 * 60; m += 15) {
        const at = instantOf(timeZone, day, m);
        if (at !== null) return at;
    }
    return null;
}

const dayOfMonth = (day: EpochDay): number => Number(fromEpochDay(day).slice(8, 10));

/** Does the schedule name this day? */
export function firesOnDay(schedule: RecurringSchedule, calendar: CompiledCalendar, day: EpochDay): boolean {
    switch (schedule.frequency) {
        case 'DAILY':
            return true;
        case 'WORKING_DAYS':
            return isWorkingDay(calendar, day);
        case 'WEEKLY':
            return (schedule.weekdays ?? []).includes(isoWeekday(day));
        case 'MONTHLY':
            return schedule.dayOfMonth === 'LAST' ? dayOfMonth(day + 1) === 1 : dayOfMonth(day) === schedule.dayOfMonth;
    }
}

/** The first time a schedule fires after `after`; `null` when no day in the next 400 is its own, as on a calendar whose holidays fill them. */
export function nextRecurringFire(schedule: RecurringSchedule, on: ScheduleCalendar, after: Date): Date | null {
    const minute = minuteOfDay(schedule.time);
    const today = todayIn(on.timeZone, after);
    for (let day = today; day <= today + SEARCH_DAYS; day++) {
        const at = firesOnDay(schedule, on.compiled, day) ? fireOn(on.timeZone, day, minute) : null;
        if (at !== null && at > after.getTime()) return new Date(at);
    }
    return null;
}

/** Of the times since `nextFireAt` that have passed by `now`, the latest within 24 hours; `null` when they are all older. */
export function latestMissedFire(schedule: RecurringSchedule, on: ScheduleCalendar, nextFireAt: Date, now: Date): Date | null {
    let cursor = new Date(Math.max(nextFireAt.getTime(), now.getTime() - RECURRING_CATCH_UP_MS) - 1);
    let latest: Date | null = null;
    // At most once a day, so 24 hours hold two at most.
    for (let next = nextRecurringFire(schedule, on, cursor); next && next.getTime() <= now.getTime(); next = nextRecurringFire(schedule, on, cursor)) {
        latest = next;
        cursor = next;
    }
    return latest;
}
