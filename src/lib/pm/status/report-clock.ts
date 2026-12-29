/**
 * The clock a status report writes its times by (Islestone module 7.4b): that of the
 * zone its days are of. A period ends, and "as of" is said, by the calendar of the
 * project's team, so a time beside them that is in UTC reads as the day before.
 *
 * Client-safe. A browser that does not know the zone by this name writes UTC, and says
 * so: the zone is named beside the times.
 */
import { wallClockIn } from '@/lib/tasks/deadline';

export interface ReportClock {
    /** The zone it shows, by its IANA name. */
    zone: string;
    /** A stored instant, as the date helpers have to be given it. */
    at(iso: string): Date;
}

export function reportClock(timeZone: string): ReportClock {
    try {
        wallClockIn(new Date(0), timeZone);
        return { zone: timeZone, at: (iso) => wallClockIn(new Date(iso), timeZone) };
    } catch {
        return { zone: 'UTC', at: (iso) => new Date(iso) };
    }
}
