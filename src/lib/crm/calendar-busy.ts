/**
 * The busy times a calendar holds (Inflect Business P08.3): its events as
 * CRM keeps them, expanded into the intervals that take time. Pure: no
 * clock, no I/O.
 *
 * A calendar is read with free and busy access only, so an event here has
 * times and nothing else: no title, no description, no people. An event is
 * one of three things:
 *
 *   - a SINGLE event, which takes its own interval while BUSY;
 *   - a SERIES, the first event of a repeating one (`recurrence` set), which
 *     takes every occurrence it repeats to while BUSY, each at the same wall
 *     time in the series' zone, so a 09:00 meeting in Sofia stays at 09:00
 *     across a daylight-saving change;
 *   - an EXCEPTION, one occurrence of a series changed on its own
 *     (`seriesEventId` and the `originalStartsAt` it replaces): the
 *     occurrence it names no longer happens where the series put it, and the
 *     exception takes its own interval only while BUSY. Cancelling one
 *     occurrence is an exception that is CANCELLED: the series and every
 *     other occurrence stay.
 *
 * Unknown reads as busy: an exception whose series CRM has not read still
 * takes its time, and a cancelled series takes none of its exceptions'.
 */
import { localDateOf, parseLocalDate, zonedTimeToUtc } from '@/lib/tasks/deadline';

export const CRM_CALENDAR_EVENT_STATUSES = ['BUSY', 'FREE', 'CANCELLED'] as const;
export type CrmCalendarEventStatusName = (typeof CRM_CALENDAR_EVENT_STATUSES)[number];

export const CRM_CALENDAR_RECURRENCE_FREQUENCIES = ['DAILY', 'WEEKLY'] as const;
export type CrmCalendarRecurrenceFrequencyName = (typeof CRM_CALENDAR_RECURRENCE_FREQUENCIES)[number];

/** The longest an event may last (a year and a day). */
export const CRM_CALENDAR_EVENT_MAX_MS = 367 * 86_400_000;
/** The largest gap between occurrences, in days or weeks. */
export const CRM_CALENDAR_RECURRENCE_INTERVAL_MAX = 366;
/** The most occurrences a series may declare. */
export const CRM_CALENDAR_RECURRENCE_COUNT_MAX = 5000;
/** The most occurrences one expansion walks for one series. */
export const CRM_CALENDAR_EXPANSION_MAX = 2000;

export interface CrmCalendarRecurrence {
    frequency: CrmCalendarRecurrenceFrequencyName;
    /** Every `interval` days or weeks. */
    interval: number;
    /** At most this many occurrences, the first included. */
    count: number | null;
    /** No occurrence starts after this instant. */
    until: Date | null;
}

/** One event as CRM keeps it. */
export interface CrmCalendarEventTimes {
    providerEventId: string;
    status: CrmCalendarEventStatusName;
    startsAt: Date;
    endsAt: Date;
    /** The series' IANA zone; set exactly on a series. */
    timeZone: string | null;
    recurrence: CrmCalendarRecurrence | null;
    seriesEventId: string | null;
    originalStartsAt: Date | null;
}

export interface BusyInterval {
    startsAt: Date;
    endsAt: Date;
    /** The event that takes it: a single event, an exception or a series. */
    providerEventId: string;
    /** For a series' occurrence, the start the series gave it. */
    occurrenceStartsAt: Date | null;
}

const DAY_MS = 86_400_000;

function occurrenceKey(seriesEventId: string, startsAt: Date): string {
    return `${seriesEventId}\u0000${startsAt.toISOString()}`;
}

function overlaps(startsAt: Date, endsAt: Date, from: Date, to: Date): boolean {
    return startsAt < to && endsAt > from;
}

/** Wall-clock parts of an instant in a zone, to the minute. */
function wallOf(instant: Date, timeZone: string): { day: string; hour: number; minute: number; ms: number } {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(instant);
    const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0') % 24;
    const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
    return { day: localDateOf(instant, timeZone), hour, minute, ms: instant.getTime() % 60_000 };
}

/**
 * The starts of a series' occurrences from index `fromIndex` (0 is the
 * series' own start), each at the series' wall time on its day, until its
 * count or its end. A wall time that does not exist that day (the hour a
 * spring change skips) starts an hour later, where the change moves it; one that
 * happens twice (the hour an autumn change repeats) starts at the first.
 */
function* occurrenceStarts(series: CrmCalendarEventTimes, fromIndex: number): Generator<{ index: number; startsAt: Date }> {
    const recurrence = series.recurrence;
    const zone = series.timeZone;
    if (!recurrence || !zone) return;
    const wall = wallOf(series.startsAt, zone);
    const first = parseLocalDate(wall.day);
    if (!first) return;
    const stepDays = (recurrence.frequency === 'WEEKLY' ? 7 : 1) * recurrence.interval;
    const base = Date.UTC(first.year, first.month - 1, first.day);
    for (let index = fromIndex; ; index += 1) {
        if (recurrence.count !== null && index >= recurrence.count) return;
        const d = new Date(base + index * stepDays * DAY_MS);
        const startsAt = index === 0
            ? series.startsAt
            : zonedTimeToUtc(
                { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: wall.hour, minute: wall.minute, ms: wall.ms },
                zone,
            );
        if (recurrence.until !== null && startsAt > recurrence.until) return;
        yield { index, startsAt };
    }
}

/**
 * Every interval the events take between `from` and `to`, ordered by start.
 * An interval is reported when it overlaps the range, whole.
 */
export function busyIntervals(events: readonly CrmCalendarEventTimes[], range: { from: Date; to: Date }): BusyInterval[] {
    const out: BusyInterval[] = [];
    const seriesById = new Map<string, CrmCalendarEventTimes>();
    const exceptions = new Map<string, CrmCalendarEventTimes>();
    for (const e of events) {
        if (e.seriesEventId !== null && e.originalStartsAt !== null) exceptions.set(occurrenceKey(e.seriesEventId, e.originalStartsAt), e);
        else if (e.recurrence !== null) seriesById.set(e.providerEventId, e);
    }

    for (const e of events) {
        const isException = e.seriesEventId !== null && e.originalStartsAt !== null;
        if (isException) {
            // A cancelled series takes none of its exceptions' time; an
            // exception whose series is unknown still does.
            const series = seriesById.get(e.seriesEventId as string);
            if (series && series.status === 'CANCELLED') continue;
            if (e.status === 'BUSY' && overlaps(e.startsAt, e.endsAt, range.from, range.to)) {
                out.push({ startsAt: e.startsAt, endsAt: e.endsAt, providerEventId: e.providerEventId, occurrenceStartsAt: null });
            }
            continue;
        }
        if (e.status !== 'BUSY') continue;
        if (e.recurrence === null) {
            if (overlaps(e.startsAt, e.endsAt, range.from, range.to)) {
                out.push({ startsAt: e.startsAt, endsAt: e.endsAt, providerEventId: e.providerEventId, occurrenceStartsAt: null });
            }
            continue;
        }
        const duration = e.endsAt.getTime() - e.startsAt.getTime();
        const stepDays = (e.recurrence.frequency === 'WEEKLY' ? 7 : 1) * e.recurrence.interval;
        // Skip ahead to a little before the range; an occurrence's index is
        // absolute, so the count still binds.
        const ahead = Math.floor((range.from.getTime() - duration - e.startsAt.getTime()) / (stepDays * DAY_MS)) - 1;
        let walked = 0;
        for (const { startsAt } of occurrenceStarts(e, Math.max(0, ahead))) {
            if (startsAt >= range.to || walked >= CRM_CALENDAR_EXPANSION_MAX) break;
            walked += 1;
            if (exceptions.has(occurrenceKey(e.providerEventId, startsAt))) continue;
            const endsAt = new Date(startsAt.getTime() + duration);
            if (overlaps(startsAt, endsAt, range.from, range.to)) {
                out.push({ startsAt, endsAt, providerEventId: e.providerEventId, occurrenceStartsAt: startsAt });
            }
        }
    }
    return out.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime() || a.providerEventId.localeCompare(b.providerEventId));
}
