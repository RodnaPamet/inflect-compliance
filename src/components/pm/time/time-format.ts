/**
 * Small client-side helpers of the PM time pages (Islestone module A19d;
 * Islestone's `components/time/time-format.ts`, sub-phase 3.4b, same
 * licensor). Dates are worded by the product's own helpers
 * (`@inflect/ui/lib/format-date`), in the reader's language; durations by
 * `useDurationText`.
 */
import { formatDateLong, formatWeekdayShort } from '@inflect/ui/lib/format-date';

/** Today's date (`YYYY-MM-DD`) in the browser's zone: the default date of a new entry on an item. */
export function todayKey(now: Date = new Date()): string {
    const two = (n: number) => String(n).padStart(2, '0');
    return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

/** "0:42" or "11:05": a running timer's hours and minutes. */
export function clockText(totalMinutes: number): string {
    const m = Math.max(0, Math.floor(totalMinutes));
    return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}

/** "Tue 24": a column of the week grid. */
export function dayHeading(ymd: string): string {
    return `${formatWeekdayShort(ymd)} ${Number(ymd.slice(8, 10))}`;
}

/** "Tue, 24 November 2026": a date in a cell's label or a list of days. */
export function dayLabel(ymd: string): string {
    return `${formatWeekdayShort(ymd)}, ${formatDateLong(ymd)}`;
}
