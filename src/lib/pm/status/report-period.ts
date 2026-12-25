/**
 * The dates the next status report is proposed for (Islestone module 7.4b).
 * Pure date-only arithmetic, client-safe: no clock and no time zone, `today` is
 * the caller's.
 *
 * The first report is on the last whole period that ended before today: the
 * week Monday to Sunday, two such weeks, or the calendar month. After that a
 * report starts the day after the last one ended, so no day is in two of
 * them; a definition nobody reported on for a while starts again at the
 * last whole period. A person may choose other dates.
 */
import { addDays, weekStartOf } from '@/lib/pm/time/week';

import type { StatusReportFrequencyName, StatusReportPeriod } from './report-types';

/** The last day of a period that starts on `from`. */
function endOf(frequency: StatusReportFrequencyName, from: string): string {
    if (frequency === 'WEEKLY') return addDays(from, 6);
    if (frequency === 'EVERY_TWO_WEEKS') return addDays(from, 13);
    // The day before the same day of the next month, or that month's last day where it is shorter.
    const [y, m, d] = from.split('-').map(Number) as [number, number, number];
    const lastOfNext = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return addDays(new Date(Date.UTC(y, m, Math.min(d, lastOfNext))).toISOString().slice(0, 10), -1);
}

/** The last whole period that ended before `today`. */
function lastWhole(frequency: StatusReportFrequencyName, today: string): StatusReportPeriod {
    if (frequency === 'MONTHLY') {
        const to = addDays(`${today.slice(0, 7)}-01`, -1);
        return { from: `${to.slice(0, 7)}-01`, to };
    }
    const to = addDays(weekStartOf(today), -1);
    return { from: addDays(to, frequency === 'WEEKLY' ? -6 : -13), to };
}

/** The next report's dates; `lastTo` is the last day any report of the definition covers. */
export function nextReportPeriod(frequency: StatusReportFrequencyName, today: string, lastTo: string | null): StatusReportPeriod {
    const whole = lastWhole(frequency, today);
    if (lastTo === null || lastTo < whole.from) return whole;
    const from = addDays(lastTo, 1);
    return { from, to: endOf(frequency, from) };
}

/**
 * The period whose draft starts by itself now (7.4c): the next one, once its last
 * day is over, or null. It is one period however long nobody reported, since the
 * next one after a long pause is the last whole one.
 */
export function dueReportPeriod(frequency: StatusReportFrequencyName, today: string, lastTo: string | null): StatusReportPeriod | null {
    const next = nextReportPeriod(frequency, today, lastTo);
    return next.to < today ? next : null;
}
