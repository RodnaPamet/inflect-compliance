/**
 * A task's deadline (Inflect Business P05.1b, decision U23: one task engine).
 *
 * Two kinds, stored apart, because they mean different things:
 *
 * - a TIMED deadline is an instant: stored in UTC (`Task.dueAt`), with the
 *   IANA zone it was set in (`Task.dueTimeZone`), so "Tuesday 10:00 in Sofia"
 *   stays Tuesday 10:00 in Sofia across a daylight-saving change;
 * - a DATE-ONLY deadline is a calendar day (`Task.dueOn`, a `date` column)
 *   in a zone. It is overdue once that day has ended there, so `dueAt` holds
 *   the day's last millisecond in that zone: every reader that compares
 *   `dueAt` with now (the overdue filters, the dashboards, the legacy due
 *   job) agrees with the date without knowing about it.
 *
 * Pure: no clock, no I/O. Zone arithmetic uses `Intl`, which carries the
 * IANA database, so no zone table lives here.
 */

/** A calendar day, `YYYY-MM-DD`. */
export type LocalDate = string;

export type TaskDeadline =
    | { kind: 'DATE'; on: LocalDate; timeZone: string }
    | { kind: 'TIME'; at: Date; timeZone: string };

/** The three columns a deadline is stored in. */
export interface StoredDeadline {
    dueAt: Date | null;
    /** A `date` column: Prisma reads it as midnight UTC of that day. */
    dueOn: Date | null;
    dueTimeZone: string | null;
}

const LOCAL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * The zone's canonical IANA name, or null when it is not one. `Intl` accepts
 * a few non-IANA spellings (`UTC+2`, `GMT`), so a name is accepted only when
 * it resolves to itself or is `UTC`.
 */
export function canonicalTimeZone(zone: unknown): string | null {
    if (typeof zone !== 'string' || zone.length === 0 || zone.length > 64) return null;
    try {
        const resolved = new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone;
        if (resolved === 'UTC' || resolved === 'Etc/UTC') return zone === 'UTC' || zone === 'Etc/UTC' ? 'UTC' : null;
        return resolved === zone && zone.includes('/') ? zone : null;
    } catch {
        return null;
    }
}

/** Parse `YYYY-MM-DD` into its parts, or null when it is not a real day. */
export function parseLocalDate(value: unknown): { year: number; month: number; day: number } | null {
    if (typeof value !== 'string') return null;
    const m = LOCAL_DATE.exec(value);
    if (!m) return null;
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    const probe = new Date(Date.UTC(year, month - 1, day));
    if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
    if (year < 1970 || year > 9999) return null;
    return { year, month, day };
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
    let f = formatters.get(timeZone);
    if (!f) {
        f = new Intl.DateTimeFormat('en-US', {
            timeZone,
            hourCycle: 'h23',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
        });
        formatters.set(timeZone, f);
    }
    return f;
}

/** The wall-clock reading of a whole-second instant in a zone, as if it were UTC. */
function wallClockAsUtc(instant: number, timeZone: string): number {
    const parts = formatterFor(timeZone).formatToParts(new Date(instant));
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
}

/** The zone's offset from UTC at a whole-second instant, in milliseconds. */
function offsetAt(instant: number, timeZone: string): number {
    return wallClockAsUtc(instant, timeZone) - instant;
}

const DAY_MS = 86_400_000;

/**
 * The instant a wall-clock time names in a zone. In an autumn overlap the
 * time happens twice and the earlier instant is returned; in a spring-forward
 * gap it never happens and the instant as far past the gap is returned (02:30
 * in a gap from 02:00 to 03:00 is 03:30). Zone offsets change at most once a
 * day, so the offsets a day before and a day after are the only candidates.
 */
export function zonedTimeToUtc(
    wall: { year: number; month: number; day: number; hour?: number; minute?: number; second?: number; ms?: number },
    timeZone: string,
): Date {
    const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour ?? 0, wall.minute ?? 0, wall.second ?? 0);
    const ms = wall.ms ?? 0;
    const before = offsetAt(asUtc - DAY_MS, timeZone);
    const after = offsetAt(asUtc + DAY_MS, timeZone);
    const fits = [asUtc - before, asUtc - after].filter((t) => wallClockAsUtc(t, timeZone) === asUtc);
    if (fits.length > 0) return new Date(Math.min(...fits) + ms);
    return new Date(asUtc - before + ms);
}

/** What a clock in a zone reads at an instant, as the date whose UTC fields say it: the date formatters write UTC, so given this they write that clock. Never an instant again. */
export function wallClockIn(instant: Date, timeZone: string): Date {
    return new Date(wallClockAsUtc(instant.getTime(), timeZone));
}

/** The calendar day an instant falls on in a zone. */
export function localDateOf(instant: Date, timeZone: string): LocalDate {
    return wallClockIn(instant, timeZone).toISOString().slice(0, 10);
}

/** The day after a calendar day. */
function nextLocalDate(on: LocalDate): { year: number; month: number; day: number } {
    const p = parseLocalDate(on);
    if (!p) throw new RangeError(`Not a calendar day: ${on}`);
    const next = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
    return { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate() };
}

/** The first instant of a calendar day in a zone. */
export function startOfLocalDay(on: LocalDate, timeZone: string): Date {
    const p = parseLocalDate(on);
    if (!p) throw new RangeError(`Not a calendar day: ${on}`);
    return zonedTimeToUtc(p, timeZone);
}

/** The last millisecond of a calendar day in a zone: the next day's start, less one. */
export function endOfLocalDay(on: LocalDate, timeZone: string): Date {
    return new Date(zonedTimeToUtc(nextLocalDate(on), timeZone).getTime() - 1);
}

/** The columns a deadline is stored in; null clears it. */
export function storedDeadline(deadline: TaskDeadline | null): StoredDeadline {
    if (deadline === null) return { dueAt: null, dueOn: null, dueTimeZone: null };
    if (deadline.kind === 'DATE') {
        const p = parseLocalDate(deadline.on);
        if (!p) throw new RangeError(`Not a calendar day: ${deadline.on}`);
        return {
            dueAt: endOfLocalDay(deadline.on, deadline.timeZone),
            dueOn: new Date(Date.UTC(p.year, p.month - 1, p.day)),
            dueTimeZone: deadline.timeZone,
        };
    }
    return { dueAt: new Date(deadline.at.getTime()), dueOn: null, dueTimeZone: deadline.timeZone };
}

/** A stored deadline read back. A legacy instant with no zone reads as a TIME in UTC. */
export function deadlineOf(row: StoredDeadline): TaskDeadline | null {
    if (row.dueOn) {
        return { kind: 'DATE', on: row.dueOn.toISOString().slice(0, 10), timeZone: row.dueTimeZone ?? 'UTC' };
    }
    if (row.dueAt) return { kind: 'TIME', at: row.dueAt, timeZone: row.dueTimeZone ?? 'UTC' };
    return null;
}

/** Whether a deadline has passed: a timed one at its instant, a date-only one once its day has ended. */
export function isPastDeadline(row: StoredDeadline, now: Date): boolean {
    return row.dueAt !== null && row.dueAt.getTime() < now.getTime();
}

/** A deadline as JSON: the instant as ISO, the day as `YYYY-MM-DD`. */
export type TaskDeadlineJson =
    | { kind: 'DATE'; on: LocalDate; timeZone: string }
    | { kind: 'TIME'; at: string; timeZone: string };

export function deadlineJson(deadline: TaskDeadline | null): TaskDeadlineJson | null {
    if (deadline === null) return null;
    return deadline.kind === 'DATE' ? deadline : { kind: 'TIME', at: deadline.at.toISOString(), timeZone: deadline.timeZone };
}
