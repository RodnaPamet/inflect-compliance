/**
 * The PM module's clock seam for "today" (Islestone; module map, F2;
 * Islestone's owner decision 180).
 *
 * Every PM usecase, notification writer and job that asks what day it is
 * takes its instant from `todayClock(timeZone)` and turns it into a day with
 * the date helpers it uses. Outside the E2E server it returns the real instant
 * (`now`, `new Date()` by default), so nothing changes. On the E2E server, with
 * `PM_E2E_TODAY` set, it returns noon of that date in `timeZone`: every cycle,
 * repeat, due window and reminder reads one fixed day for the whole run, so a
 * run that crosses midnight cannot split a spec across two days.
 *
 * Only "today" moves. Stored instants (`createdAt`, a transition's time) stay
 * the database's and the process's real time; a conversion of a stored
 * instant to a day never goes through this seam.
 *
 * `src/env.ts` refuses `PM_E2E_TODAY` in production unless `NEXT_TEST_MODE=1`.
 * This module is the only reader of the value;
 * `tests/guards/pm-today-clock-and-queue-seams.test.ts` holds the module's callers to it.
 *
 * Copied from Islestone (`src/lib/clock.ts`), same licensor; the variable is
 * renamed for the module.
 */
import { env } from '@/env';

const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Whether `value` is a real calendar date written `YYYY-MM-DD`. */
export function isCalendarDate(value: string): boolean {
    const m = CALENDAR_DATE.exec(value);
    if (!m) return false;
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const at = new Date(Date.UTC(y, mo - 1, d));
    return at.getUTCFullYear() === y && at.getUTCMonth() === mo - 1 && at.getUTCDate() === d;
}

/** The E2E server's fixed date (`YYYY-MM-DD`), or `null` when the seam is off. */
export function fixedTestToday(): string | null {
    const value = env.PM_E2E_TODAY as string | undefined;
    return value && isCalendarDate(value) ? value : null;
}

/**
 * An instant that falls on today's date in `timeZone`. Off the E2E server,
 * `now` itself. On it, noon of `PM_E2E_TODAY` in `timeZone` (noon, so a
 * daylight-saving change cannot move it to another date).
 */
export function todayClock(timeZone: string, now: Date = new Date()): Date {
    const fixed = fixedTestToday();
    return fixed ? noonIn(fixed, timeZone) : now;
}

/** Noon of the calendar date `ymd` as seen in IANA zone `timeZone`. */
export function noonIn(ymd: string, timeZone: string): Date {
    const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
    const utcNoon = Date.UTC(y, m - 1, d, 12);
    return new Date(utcNoon - offsetAt(utcNoon, timeZone));
}

/** The zone's offset from UTC, in milliseconds, at the instant `at`. */
function offsetAt(at: number, timeZone: string): number {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
    }).formatToParts(new Date(at));
    const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? 0);
    const wall = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'));
    return wall - at;
}
