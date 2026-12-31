/**
 * A project's status: its shapes and bounds (Islestone module 7.4a; its
 * roadmap 7.4). Client-safe: the page, the pure rules
 * (`domain/pm/status/`) and the usecase import them.
 *
 * Two halves, apart on purpose:
 *
 *   - **`ProjectStatusFacts`** is what a status report may file and a model may
 *     read (7.4b, 7.4d): plain JSON, each item by its id, and nobody in it. No
 *     field names a person or counts one's work (Islestone's decision 330);
 *     `tests/integration/pm-project-status.test.ts` holds it to that.
 *   - **`notForReports`** is who is over capacity: read at the moment for
 *     somebody who may open the Workload page, and never stored or sent on.
 *
 * Dates are `YYYY-MM-DD`; lengths are working days.
 */
import { DEFAULT_ANALYTICS_WINDOW_WEEKS } from '@/lib/pm/analytics/types';

/** The most items any list here names; `more` says how many it leaves out. */
export const STATUS_LIST_LIMIT = 25;
/** The most blockers named beside a blocked item, and the most items named beside a blocker. */
export const STATUS_BESIDE_LIMIT = 3;
/** The weeks of the team's own cycle times an item's age is judged by: the Analytics page's default window. */
export const STATUS_CYCLE_TIME_WEEKS = DEFAULT_ANALYTICS_WINDOW_WEEKS;
/** The periods the page offers, in weeks back from today. */
export const STATUS_PERIOD_WEEKS = [1, 2, 4, 12] as const;
export const DEFAULT_STATUS_PERIOD_WEEKS = 2;

export interface StatusItem {
    workItemId: string;
    /** The item's key and title now. */
    key: string;
    title: string;
}

/** A list with its limit: `total` counts all of it, `more` those not named here. */
export interface StatusList<T> {
    total: number;
    items: T[];
    more: number;
}

/** How an item came into the project's work: made here, brought by an import, moved in from another project, or taken up again (reopened after a cancellation, or restored). */
export const STATUS_ADDED_HOW = ['CREATED', 'IMPORTED', 'MOVED_IN', 'BACK'] as const;
export type StatusAddedHow = (typeof STATUS_ADDED_HOW)[number];
/** How an item left it. */
export const STATUS_LEFT_HOW = ['MOVED', 'CANCELLED', 'DELETED'] as const;
export type StatusLeftHow = (typeof STATUS_LEFT_HOW)[number];

export interface DoneStatusItem extends StatusItem {
    on: string;
}
export interface AddedStatusItem extends StatusItem {
    how: StatusAddedHow;
    on: string;
}
export interface LeftStatusItem extends StatusItem {
    how: Exclude<StatusLeftHow, 'DELETED'>;
    on: string;
}
export interface SlippedStatusItem extends StatusItem {
    /** The date the item had before its first change of the period. */
    from: string;
    /** The date it had at the period's end. */
    to: string;
    /** Working days between them on the team's calendar; 0 when only days off lie between. */
    workingDays: number;
}
export interface UndatedStatusItem extends StatusItem {
    from: string;
}

/**
 * How much of the period the record of due dates covers (7.0). `WHOLE`: every
 * change of it was written down. `PART`: only those from `since` on. `NONE`:
 * nothing has been written down yet, so nothing can be said.
 */
export type DueDateRecord = { covers: 'WHOLE' } | { covers: 'PART'; since: string } | { covers: 'NONE' };

export interface BlockedStatusItem extends StatusItem {
    dueDate: string | null;
    /** The open items that block it, the first due first. */
    blockers: StatusItem[];
    /** Open blockers not named above. */
    moreBlockers: number;
    /** Open blockers in projects the reader does not see: counted, never named. */
    hiddenBlockers: number;
}

export interface LongStartedStatusItem extends StatusItem {
    startedOn: string;
    age: number;
}

/** Started for longer than the team's own work takes. */
export interface LongStartedSignal {
    raised: boolean;
    /** The team's 85th percentile cycle time over `history`; null with too little of it to judge by. */
    limit: number | null;
    /** `measured` items the team finished with a known cycle time, of the `needed`. */
    history: { from: string; to: string; measured: number; needed: number };
    items: StatusList<LongStartedStatusItem>;
}

export interface CriticalBlockerItem extends StatusItem {
    /** Working days the schedule is late along it, 0 when it is not. */
    lateDays: number;
    holdsUp: StatusItem[];
    moreHeldUp: number;
}

/** Open items that others wait for on the critical path the project's timeline draws. */
export interface CriticalBlockersSignal {
    raised: boolean;
    /**
     * Why there is no path, as the timeline says it. `NO_DATES`: no open item
     * has a date. `TOO_LARGE`: more items than a timeline holds. `CYCLE`: items
     * that block each other in a loop have no schedule.
     */
    schedule: 'KNOWN' | 'NO_DATES' | 'TOO_LARGE' | 'CYCLE';
    items: StatusList<CriticalBlockerItem>;
}

/** More work came in than was finished. */
export interface ScopeGrowthSignal {
    raised: boolean;
    added: number;
    done: number;
    left: number;
}

export interface ProjectStatusFacts {
    project: { id: string; key: string; name: string };
    period: {
        from: string;
        /** The day asked for; the period ends no later than `asOf`. */
        to: string;
        /** Today in `timeZone`: the lists about now and the signals are of this day. */
        asOf: string;
        /** The zone of the project's working calendar, in which its days begin and end. */
        timeZone: string;
    };
    /** Open items now. */
    openNow: number;
    done: StatusList<DoneStatusItem>;
    added: StatusList<AddedStatusItem> & { byHow: Record<StatusAddedHow, number> };
    /** An item that left and came back is not here. A deleted one is in `total` and `byHow`, never named and not in `more`. */
    left: StatusList<LeftStatusItem> & { byHow: Record<StatusLeftHow, number> };
    slipped: StatusList<SlippedStatusItem> & {
        record: DueDateRecord;
        /** Items whose due date was taken away. */
        undated: StatusList<UndatedStatusItem>;
        /** Items whose due date moved earlier: counted, no slip. */
        earlier: number;
    };
    blocked: StatusList<BlockedStatusItem>;
    signals: { longStarted: LongStartedSignal; criticalBlockers: CriticalBlockersSignal; scopeGrowth: ScopeGrowthSignal };
}

export interface PersonOverCapacity {
    userId: string;
    name: string | null;
    /** The weeks they are over, by their Monday, and by how many minutes. */
    weeks: Array<{ week: string; overMinutes: number }>;
}

/**
 * Who among the people working on the project is over capacity, as the Workload
 * page's own filter says it. For the reader's eyes: never in a filed report,
 * never given to a model.
 */
export interface StatusNotForReports {
    /** False when the workload is too large to read at once. */
    known: boolean;
    overCapacity: StatusList<PersonOverCapacity>;
}

export interface ProjectStatusResponse {
    facts: ProjectStatusFacts;
    /** Absent for a reader who may not see workload, never null or empty for want of it. */
    notForReports?: StatusNotForReports;
}
