/**
 * The PM module's work-item list sorts (Islestone module A5b; Islestone's
 * `src/lib/work-items/list-sorts.ts`, same licensor). Each has a default
 * direction; `manual` has none (the order is the board's and the list's one
 * `sortKey`). A custom field's sort is `cf:<fieldId>` (`customFieldOrder`).
 * Client-safe.
 */
export const LIST_SORTS = ['manual', 'updated', 'created', 'due', 'priority', 'key'] as const;
export type ListSort = (typeof LIST_SORTS)[number];

export type SortDirection = 'asc' | 'desc';

/** The direction each sort reads in when none is given. */
export const DEFAULT_SORT_DIRECTION: Record<ListSort, SortDirection> = {
    manual: 'asc',
    updated: 'desc',
    created: 'desc',
    due: 'asc',
    priority: 'asc',
    key: 'asc',
};

/** A list order as the query takes it: a named sort or `cf:<fieldId>`. */
export type ListOrder = ListSort | `cf:${string}`;

/**
 * My Work's "An agent asks you" (6.3b): the oldest question first. Taken only
 * with `agentAsks`, so no sort menu and no saved view offers it.
 */
export const QUESTION_ORDER = 'asked';

export function isListSort(value: string): value is ListSort {
    return (LIST_SORTS as readonly string[]).includes(value);
}

export function isListOrder(value: string): value is ListOrder {
    return isListSort(value) || /^cf:[A-Za-z0-9_-]{1,64}$/.test(value);
}
