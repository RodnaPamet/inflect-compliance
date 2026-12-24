/**
 * The week time is read by (Islestone module A19c; Islestone's
 * `src/lib/time/week.ts`, same licensor; its ADR 0012 §3 and owner decision
 * 268): Monday to Sunday, by each entry's date, as the product's date pickers
 * start their weeks (`WEEK_STARTS_ON = 1`). Date-only arithmetic over
 * `YYYY-MM-DD` keys: no time zone enters once a date is set, so the week of a
 * date is the same in every process zone.
 *
 * Client-safe and pure.
 */
import { WEEK_STARTS_ON } from '@/components/ui/date-picker/week-start';

const DAY_MS = 86_400_000;

function utcOf(ymd: string): number {
    const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
    return Date.UTC(y, m - 1, d);
}

/** `ymd` moved by `days` calendar days. */
export function addDays(ymd: string, days: number): string {
    return new Date(utcOf(ymd) + days * DAY_MS).toISOString().slice(0, 10);
}

/** The Monday that starts the week holding `ymd`. */
export function weekStartOf(ymd: string): string {
    const day = new Date(utcOf(ymd)).getUTCDay();
    const back = (day - WEEK_STARTS_ON + 7) % 7;
    return addDays(ymd, -back);
}

/** The seven dates of the week starting `weekStart`, Monday first. */
export function weekDays(weekStart: string): string[] {
    return Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
}

/** The ISO weekday of `ymd`: 1 Monday to 7 Sunday, as working calendars name them. */
export function isoWeekday(ymd: string): number {
    return new Date(utcOf(ymd)).getUTCDay() || 7;
}

/** The date-only value Prisma stores for `ymd` (UTC midnight). */
export function dateOnlyValue(ymd: string): Date {
    return new Date(`${ymd}T00:00:00.000Z`);
}

/** The `YYYY-MM-DD` key of a stored date-only value (its UTC parts, never converted). */
export function dateKeyOf(d: Date): string {
    return d.toISOString().slice(0, 10);
}
