/**
 * When a task's deadline reminder is sent (Inflect Business P05.3, U23).
 *
 * Pure and clock-free: every function takes the instant it decides for, so
 * the schedule written when a task changes (`usecases/task-reminders.ts`) and
 * the decision taken when it is due (`jobs/task-reminder-dispatch.ts`) are the
 * same function of the same facts.
 *
 *   - A date-only deadline is reminded at 09:00 on its day in the person's
 *     zone, and never later than an hour before the day ends in the deadline's
 *     own zone.
 *   - A timed deadline is reminded an hour before it.
 *   - A reminder whose time has come is sent now; a passed deadline is never
 *     reminded ("no late reminder").
 *   - Inside the person's quiet hours it moves to their end, or, when that is
 *     past the deadline, to a quarter of an hour before they begin; when
 *     neither is possible it is not sent.
 *
 * The person's zone is Europe/Sofia until they choose another. Daylight
 * saving is the zone's own: a wall time that does not exist (the spring gap)
 * is read past the gap, one that happens twice (the autumn overlap) the
 * first time, as `zonedTimeToUtc` reads every deadline.
 */
import {
    endOfLocalDay,
    localDateOf,
    parseLocalDate,
    zonedTimeToUtc,
    type LocalDate,
    type TaskDeadline,
} from './deadline';

/** The zone a person has until they choose another. */
export const DEFAULT_REMINDER_TIME_ZONE = 'Europe/Sofia';
/** A date-only deadline's reminder: this many minutes after local midnight. */
export const DATE_REMINDER_MINUTE = 9 * 60;
/** A timed deadline's reminder comes this long before it. */
export const REMINDER_LEAD_MS = 60 * 60_000;
/** Moved before quiet hours, a reminder comes this long before they begin. */
export const BEFORE_QUIET_HOURS_MS = 15 * 60_000;
/** A reminder this close to its time is sent rather than deferred. */
export const DISPATCH_SLACK_MS = 60_000;

const MINUTES_PER_DAY = 24 * 60;
const DAY_MS = 24 * 60 * 60_000;

export interface QuietHours {
    /** Minutes after local midnight, 0..1439. */
    startMinute: number;
    /** Minutes after local midnight, 0..1439; before `startMinute` wraps past midnight. */
    endMinute: number;
}

export interface ReminderPreference {
    timeZone: string;
    quietHours: QuietHours | null;
}

export const DEFAULT_REMINDER_PREFERENCE: ReminderPreference = Object.freeze({
    timeZone: DEFAULT_REMINDER_TIME_ZONE,
    quietHours: null,
});

/** Why a reminder is not sent. */
export type ReminderSkip = 'DEADLINE_PASSED' | 'QUIET_HOURS';

export type ReminderPlan = { fireAt: Date } | { skip: ReminderSkip };

/** The notice a reminder writes: the stock sentences of a task due today or tomorrow. */
export type ReminderNoticeKind = 'TASK_DUE_TODAY' | 'TASK_DUE_DAY';

/** Quiet hours from the two stored columns, or none when either is unset or they are equal. */
export function quietHoursOf(startMinute: number | null | undefined, endMinute: number | null | undefined): QuietHours | null {
    if (!isMinuteOfDay(startMinute) || !isMinuteOfDay(endMinute) || startMinute === endMinute) return null;
    return { startMinute, endMinute };
}

export function isMinuteOfDay(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < MINUTES_PER_DAY;
}

/** The instant a deadline falls at: a date-only one at its day's last millisecond in its zone. */
export function deadlineInstant(deadline: TaskDeadline): Date {
    return deadline.kind === 'DATE' ? endOfLocalDay(deadline.on, deadline.timeZone) : deadline.at;
}

/** Minutes after local midnight of an instant, in a zone. */
export function wallMinuteOf(instant: Date, timeZone: string): number {
    const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
    }).formatToParts(instant);
    const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
    const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
    return (hour % 24) * 60 + minute;
}

/** Whether an instant falls inside quiet hours (start included, end excluded). */
export function isInQuietHours(instant: Date, quiet: QuietHours, timeZone: string): boolean {
    const m = wallMinuteOf(instant, timeZone);
    return quiet.startMinute < quiet.endMinute
        ? m >= quiet.startMinute && m < quiet.endMinute
        : m >= quiet.startMinute || m < quiet.endMinute;
}

function shiftDate(on: LocalDate, days: number): { year: number; month: number; day: number } {
    const p = parseLocalDate(on);
    if (!p) throw new RangeError(`Not a calendar day: ${on}`);
    const d = new Date(Date.UTC(p.year, p.month - 1, p.day) + days * DAY_MS);
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

function atMinute(day: { year: number; month: number; day: number }, minute: number, timeZone: string): Date {
    return zonedTimeToUtc({ ...day, hour: Math.floor(minute / 60), minute: minute % 60 }, timeZone);
}

/**
 * The quiet window an instant inside quiet hours belongs to: when it began and
 * when it ends. Only meaningful when `isInQuietHours` holds.
 */
export function quietWindowAround(instant: Date, quiet: QuietHours, timeZone: string): { start: Date; end: Date } {
    const today = localDateOf(instant, timeZone);
    if (quiet.startMinute < quiet.endMinute) {
        return {
            start: atMinute(shiftDate(today, 0), quiet.startMinute, timeZone),
            end: atMinute(shiftDate(today, 0), quiet.endMinute, timeZone),
        };
    }
    // Wrapping past midnight: before the end, the window began yesterday.
    const afterStart = wallMinuteOf(instant, timeZone) >= quiet.startMinute;
    return afterStart
        ? {
              start: atMinute(shiftDate(today, 0), quiet.startMinute, timeZone),
              end: atMinute(shiftDate(today, 1), quiet.endMinute, timeZone),
          }
        : {
              start: atMinute(shiftDate(today, -1), quiet.startMinute, timeZone),
              end: atMinute(shiftDate(today, 0), quiet.endMinute, timeZone),
          };
}

/** Calendar days from today to the deadline's day, both in the person's zone (a date-only deadline's day is its own). */
export function daysUntilDeadlineDay(deadline: TaskDeadline, at: Date, timeZone: string): number {
    const dueDay = deadline.kind === 'DATE' ? deadline.on : localDateOf(deadline.at, timeZone);
    const today = localDateOf(at, timeZone);
    return Math.round((Date.parse(`${dueDay}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY_MS);
}

/** The notice a reminder sent at `at` writes, or null when neither sentence is true of it. */
export function reminderNoticeKind(deadline: TaskDeadline, at: Date, timeZone: string): ReminderNoticeKind | null {
    const days = daysUntilDeadlineDay(deadline, at, timeZone);
    if (days <= 0) return 'TASK_DUE_TODAY';
    if (days === 1) return 'TASK_DUE_DAY';
    return null;
}

/**
 * When the reminder of this deadline is sent, decided at `now`, or why it is
 * not. The answer is never before `now` and always before the deadline.
 */
export function planReminder(deadline: TaskDeadline, preference: ReminderPreference, now: Date): ReminderPlan {
    const due = deadlineInstant(deadline);
    if (due.getTime() <= now.getTime()) return { skip: 'DEADLINE_PASSED' };
    const latest = due.getTime() - REMINDER_LEAD_MS;
    let planned: number;
    if (deadline.kind === 'DATE') {
        const day = parseLocalDate(deadline.on);
        if (!day) throw new RangeError(`Not a calendar day: ${deadline.on}`);
        planned = Math.min(atMinute(day, DATE_REMINDER_MINUTE, preference.timeZone).getTime(), latest);
    } else {
        planned = latest;
    }
    const at = new Date(Math.max(planned, now.getTime()));
    const chosen = withinQuietHours(at, due, preference, now);
    if ('skip' in chosen) return chosen;
    // Neither sentence would be true of a reminder two days early (quiet hours
    // that take most of the day): send none rather than a wrong one.
    if (reminderNoticeKind(deadline, chosen.fireAt, preference.timeZone) === null) return { skip: 'QUIET_HOURS' };
    return chosen;
}

function withinQuietHours(at: Date, due: Date, preference: ReminderPreference, now: Date): ReminderPlan {
    const quiet = preference.quietHours;
    if (!quiet || !isInQuietHours(at, quiet, preference.timeZone)) return { fireAt: at };
    const window = quietWindowAround(at, quiet, preference.timeZone);
    if (window.end.getTime() < due.getTime()) return { fireAt: window.end };
    const before = window.start.getTime() - BEFORE_QUIET_HOURS_MS;
    if (before >= now.getTime() && before < due.getTime()) return { fireAt: new Date(before) };
    return { skip: 'QUIET_HOURS' };
}

/**
 * At dispatch: send now, wait until `fireAt`, or decline. A plan whose time is
 * within a minute of `now` is sent, so a pass running a few seconds early does
 * not defer a reminder by one more pass.
 */
export function dispatchDecision(
    deadline: TaskDeadline,
    preference: ReminderPreference,
    now: Date,
): { send: ReminderNoticeKind } | { wait: Date } | { skip: ReminderSkip } {
    const plan = planReminder(deadline, preference, now);
    if ('skip' in plan) return plan;
    if (plan.fireAt.getTime() - now.getTime() > DISPATCH_SLACK_MS) return { wait: plan.fireAt };
    const kind = reminderNoticeKind(deadline, now, preference.timeZone);
    return kind === null ? { skip: 'QUIET_HOURS' } : { send: kind };
}
