/**
 * Placing a changed item in what a tab shows (Islestone module A28b;
 * Islestone's `live-place.ts`, sub-phase 4.3b, same licensor; its owner
 * decision 430): pure, so the rule is property-tested against what reading the
 * list again would show.
 *
 * A change notice names an item; the rows read answers its list row, or
 * `access: 'none'` (missing, deleted or invisible alike). For each mounted
 * list, timeline and calendar the change becomes one of:
 *
 *   - `skip`: nothing to do (the list does not hold it and it does not
 *     belong, or what is held is as new as the answer: an echo);
 *   - new data: the row placed (by the list's order when the client can
 *     compare it, else where it was), taken out, or its fields changed;
 *   - `ask`: the client cannot tell whether the row belongs (`rowBelongs`
 *     answered `unknown`: free text, a goal, "waiting on me", watching…), so
 *     the list route is asked with its own filters and the ids
 *     (`GET /pm/work-items?<filters>&ids=`), and the change is placed again
 *     with what it answered;
 *   - `revalidate`: the row belongs but the client cannot place it (a new row
 *     in a sort it cannot compare; a timeline, which draws relations and
 *     context rows around its rows, gaining one), so the read is made again.
 */
import type { WorkItemPage, WorkItemRow } from '@/lib/pm/work-items/types';
import { placeRowInTimeline, removeRowFromTimeline, type TimelineData } from '@/lib/pm/work-items/timeline';
import { placeRowInCalendar, removeRowFromCalendar, type CalendarResponse } from '@/lib/pm/work-items/calendar';

import { clientOrdered, rowBelongs, type WorkItemListFilters } from './list-filters';
import { placeRow, removeRowFromPages } from './work-item-cache';

export type Belonging = 'yes' | 'no' | 'unknown';

/** What the rows read answered for one changed id. */
export type RowChange =
    | {
          access: 'read';
          row: WorkItemRow;
          /** Place it even when what is held is as new (a sub-resource on the row changed without a version: labels, review, fields, order). */
          force?: boolean;
      }
    | { access: 'none'; id: string };

export const changeId = (change: RowChange): string => (change.access === 'read' ? change.row.id : change.id);

export type Plan<T> = { kind: 'skip' } | { kind: 'data'; data: T } | { kind: 'ask' } | { kind: 'revalidate' };

/** Is what is held as new as the answer (an echo of this tab's own write, or a notice already placed)? */
function isStale(heldVersion: number | undefined, change: RowChange): boolean {
    if (change.access !== 'read' || change.force || heldVersion === undefined) return false;
    return heldVersion >= change.row.version;
}

function heldRow(pages: readonly WorkItemPage[], id: string): WorkItemRow | undefined {
    for (const page of pages) {
        const found = page.items.find((r) => r.id === id);
        if (found) return found;
    }
    return undefined;
}

/**
 * One change in one list's loaded pages. `known` is what the list route
 * answered for this id (an `ask`), which wins over the client's own rule.
 */
export function planListChange(pages: WorkItemPage[], filters: WorkItemListFilters, change: RowChange, known?: 'yes' | 'no'): Plan<WorkItemPage[]> {
    const id = changeId(change);
    const held = heldRow(pages, id);
    if (change.access === 'none') return held ? { kind: 'data', data: removeRowFromPages(pages, id) } : { kind: 'skip' };
    if (isStale(held?.version, change) && known === undefined) return { kind: 'skip' };
    const belongs: Belonging = known ?? rowBelongs(filters, change.row);
    if (belongs === 'no') return held ? { kind: 'data', data: removeRowFromPages(pages, id) } : { kind: 'skip' };
    if (belongs === 'unknown') return { kind: 'ask' };
    if (!clientOrdered(filters.order, filters.dir)) {
        // Where it was: the next revalidation settles its place; a row the
        // list did not hold has no place the client can compute.
        return held ? { kind: 'data', data: placeRow(pages, filters, change.row, 'unknown') } : { kind: 'revalidate' };
    }
    return { kind: 'data', data: placeRow(pages, filters, change.row, 'yes') };
}

/** Every change in one list; what to ask and whether to revalidate, beside the new pages. */
export function planListChanges(
    pages: WorkItemPage[],
    filters: WorkItemListFilters,
    changes: readonly RowChange[],
    known: ReadonlyMap<string, 'yes' | 'no'> = new Map(),
): { pages: WorkItemPage[]; ask: string[]; revalidate: boolean } {
    let out = pages;
    const ask: string[] = [];
    let revalidate = false;
    for (const change of changes) {
        const plan = planListChange(out, filters, change, known.get(changeId(change)));
        if (plan.kind === 'data') out = plan.data;
        else if (plan.kind === 'ask') ask.push(changeId(change));
        else if (plan.kind === 'revalidate') revalidate = true;
    }
    return { pages: out, ask, revalidate };
}

/** One change in a cached timeline. */
export function planTimelineChange(current: TimelineData, filters: WorkItemListFilters, change: RowChange, known?: 'yes' | 'no'): Plan<TimelineData> {
    const id = changeId(change);
    const held = current.rows.find((r) => r.id === id);
    if (change.access === 'none') {
        const next = held ? removeRowFromTimeline(current, id) : null;
        return next ? { kind: 'data', data: next } : { kind: 'skip' };
    }
    if (isStale(held?.version, change) && known === undefined) return { kind: 'skip' };
    const belongs: Belonging = known ?? rowBelongs(filters, change.row);
    if (belongs === 'no') {
        const next = held ? removeRowFromTimeline(current, id) : null;
        return next ? { kind: 'data', data: next } : { kind: 'skip' };
    }
    if (belongs === 'unknown') return { kind: 'ask' };
    if (!held) return { kind: 'revalidate' };
    const next = placeRowInTimeline(current, change.row);
    return next ? { kind: 'data', data: next } : { kind: 'revalidate' };
}

/** One change in a cached calendar. */
export function planCalendarChange(current: CalendarResponse, filters: WorkItemListFilters, change: RowChange, known?: 'yes' | 'no'): Plan<CalendarResponse> {
    const id = changeId(change);
    const held = current.items.find((i) => i.id === id);
    if (change.access === 'none') {
        const next = held ? removeRowFromCalendar(current, id) : null;
        return next ? { kind: 'data', data: next } : { kind: 'skip' };
    }
    if (isStale(held?.version, change) && known === undefined) return { kind: 'skip' };
    const belongs: Belonging = known ?? rowBelongs(filters, change.row);
    if (belongs === 'unknown') return { kind: 'ask' };
    const next = placeRowInCalendar(current, change.row, belongs);
    if (next === null) return { kind: 'revalidate' };
    return next === current ? { kind: 'skip' } : { kind: 'data', data: next };
}

/** Every change in a cached read with one of the planners above. */
export function planChanges<T>(
    current: T,
    filters: WorkItemListFilters,
    changes: readonly RowChange[],
    planner: (current: T, filters: WorkItemListFilters, change: RowChange, known?: 'yes' | 'no') => Plan<T>,
    known: ReadonlyMap<string, 'yes' | 'no'> = new Map(),
): { data: T; ask: string[]; revalidate: boolean } {
    let out = current;
    const ask: string[] = [];
    let revalidate = false;
    for (const change of changes) {
        const plan = planner(out, filters, change, known.get(changeId(change)));
        if (plan.kind === 'data') out = plan.data;
        else if (plan.kind === 'ask') ask.push(changeId(change));
        else if (plan.kind === 'revalidate') revalidate = true;
    }
    return { data: out, ask, revalidate };
}

/**
 * Could a list with these filters hold an item of one of these projects?
 * Decided from the notice alone, before any read: a list of other projects
 * never asks for the row.
 */
export function mayHoldProject(filters: WorkItemListFilters, projectIds: Iterable<string>): boolean {
    if (!filters.projectId) return true;
    const wanted = new Set(filters.projectId.split(',').map((v) => v.trim()));
    for (const id of projectIds) if (wanted.has(id)) return true;
    return false;
}
