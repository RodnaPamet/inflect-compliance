/**
 * Due dates of PM work items (Islestone module A2, its reminder windows A12c
 * and those of a review step A13c;
 * Islestone's `src/app-layer/domain/work-item-due.ts` and the windows of its
 * `src/app-layer/notifications/work-item-due.ts` and
 * `src/app-layer/jobs/work-item-due-notification.ts`, same licensor). Due dates
 * are date-only: never pass one through a time zone, only "today".
 */

/** "Due soon": open and overdue, or due within this many days. */
export const DUE_SOON_DAYS = 7;

/** The list's due filters: overdue, the next seven days, or due soon. */
export const DUE_FILTERS = ['overdue', 'next7d', 'soon'] as const;
export type DueFilter = (typeof DUE_FILTERS)[number];

/** The days before an item's due date its people are reminded on. The days between ring nobody. */
export const DUE_WINDOWS = { WEEK: 7, DAY: 1, TODAY: 0 } as const;
export type DueWindow = keyof typeof DUE_WINDOWS;

const MS_PER_DAY = 86_400_000;

/** The reminder window a date-only due date is on when it is `today` (date-only too), or null. */
export function dueWindowOn(dueDate: Date, today: Date): DueWindow | null {
    const days = Math.round((dueDate.getTime() - today.getTime()) / MS_PER_DAY);
    return (Object.keys(DUE_WINDOWS) as DueWindow[]).find((w) => DUE_WINDOWS[w] === days) ?? null;
}

/** When an open review step's pending reviewers are reminded: the day it is due, the working day before, or that it is overdue. */
export type ReviewDueWindow = 'TODAY' | 'NEXT' | 'OVERDUE';

/** The window a review step due on `dueOn` is on, on its team's calendar (Islestone's owner decision 161), or null. All date-only. */
export function reviewDueWindowOn(dueOn: Date, today: Date, nextWorkingDay: Date): ReviewDueWindow | null {
    const due = dueOn.getTime();
    if (due === today.getTime()) return 'TODAY';
    if (due < today.getTime()) return 'OVERDUE';
    return due === nextWorkingDay.getTime() ? 'NEXT' : null;
}

/** The due dates that are on a window `today`, the soonest first. */
export function dueDatesRemindedOn(today: Date): Date[] {
    return Object.values(DUE_WINDOWS)
        .sort((a, b) => a - b)
        .map((days) => new Date(today.getTime() + days * MS_PER_DAY));
}
