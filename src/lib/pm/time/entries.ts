/**
 * Time entries (Islestone module A19c; Islestone's `src/lib/time/entries.ts`,
 * same licensor; its ADR 0012 §2 and owner decisions 260 to 267): the limits
 * and the shapes the routes answer, shared by the usecases, the request
 * schemas and, from A19d, the pages.
 *
 * An entry is whole minutes, 1 to 1,440, never rounded (decision 264); a
 * person's day holds at most 1,440 minutes. The timer's arithmetic arrives
 * with the timer (A19d), an item's billable default with rates (A20).
 *
 * Client-safe and pure. Durations are typed and shown through the estimate's
 * one parser and formatter (`src/lib/pm/work-items/estimate.ts`).
 */

export const TIME_LIMITS = {
    /** One entry, and a person's day: 24 hours (CHECK `TimeEntry_minutes_range`). */
    minutesMax: 1_440,
    /** An entry's description, in characters of plaintext. */
    descriptionMax: 2_000,
    /** An item's entries on one page. */
    itemPage: 50,
} as const;

/** The item an entry names, as a reader may see it. */
export type TimeEntryItem =
    | {
          kind: 'visible';
          id: string;
          key: string;
          title: string;
          projectId: string;
          closed: boolean;
      }
    /** Purged, or soft-deleted: "Deleted item" (decision 261). */
    | { kind: 'deleted' }
    /** In a project the reader cannot see: "Item you cannot see". */
    | { kind: 'hidden' };

/** One entry as the routes answer it. */
export interface TimeEntryData {
    id: string;
    userId: string;
    workItemId: string | null;
    projectId: string;
    /** `YYYY-MM-DD`. */
    workDate: string;
    /** NULL only while a timer is on (A19d). */
    minutes: number | null;
    source: 'MANUAL' | 'TIMER';
    billable: boolean;
    /** Shown to the person, and to a `pm_time.view` holder (decision 266). */
    description: string | null;
    version: number;
    createdAt: string;
    updatedAt: string;
}

/** A person's week (`GET /pm/time-entries?week=`). */
export interface TimeWeekData {
    userId: string;
    /** The Monday, `YYYY-MM-DD`. */
    weekStart: string;
    entries: Array<TimeEntryData & { item: TimeEntryItem }>;
    /** Minutes per date of the week, Monday first (finished entries only). */
    dayTotals: Array<{ date: string; minutes: number }>;
    totalMinutes: number;
    /** What the caller may do with this week (asked on the server). */
    viewer: { edit: boolean };
}

/** An item's time (`GET /pm/work-items/:id/time`). */
export interface WorkItemTimeData {
    workItemId: string;
    /** Every finished entry on the item, all people; NULL when the caller sees only their own (no `pm_time.view`). */
    totalMinutes: number | null;
    ownMinutes: number;
    entries: Array<TimeEntryData & { personName: string | null }>;
    pageInfo: { hasNextPage: boolean; nextCursor?: string };
    viewer: {
        /** May add time here (`pm_time.track`, a person, a project that is not archived). */
        track: boolean;
        /** Sees other people's entries and the item's total (`pm_time.view`). */
        viewAll: boolean;
    };
}
