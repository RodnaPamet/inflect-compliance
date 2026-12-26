/**
 * The names a saved view and a list's address have for what they set: the
 * filters and the board's lanes. Apart from the schema that validates a view
 * (`saved-view.ts`), so that a page which only reads an address loads no
 * validator. Client-safe.
 */

/** The filter keys a view stores: the work-item filters (`list-choices.ts`) or a field's `cf.<fieldId>`. */
export const VIEW_FILTER_KEYS = ['stateCategory', 'stateId', 'priority', 'typeId', 'labelId', 'assigneeId', 'projectId', 'cycleId', 'milestoneId', 'waitingOnId', 'reviewerId', 'delegate', 'goalId', 'initiativeId', 'due'] as const;

/** The board's lanes a view stores (`LANE_BY_VALUES`, `board/board-model.ts`); a field's `cf:<fieldId>` too (A5c3). */
export const VIEW_LANES = ['none', 'assignee', 'priority', 'type', 'label', 'project', 'cycle', 'milestone', 'waitingOn'] as const;

/** A field's lanes, `cf:<fieldId>`. */
export const FIELD_LANE = /^cf:[A-Za-z0-9_-]{1,64}$/;

/** What one view may hold. */
export const VIEW_FILTER_LIMITS = { filters: 30, values: 100, valueLength: 64, words: 200 } as const;
