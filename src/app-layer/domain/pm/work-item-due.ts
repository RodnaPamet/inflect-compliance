/**
 * Due dates of PM work items (Islestone module A2; Islestone's
 * `src/app-layer/domain/work-item-due.ts`, its first part, same licensor).
 * Due dates are date-only: never pass one through a time zone. The reminder
 * windows and recipients arrive with A12.
 */

/** "Due soon": open and overdue, or due within this many days. */
export const DUE_SOON_DAYS = 7;

/** The list's due filters: overdue, the next seven days, or due soon. */
export const DUE_FILTERS = ['overdue', 'next7d', 'soon'] as const;
export type DueFilter = (typeof DUE_FILTERS)[number];
