'use client';

/**
 * The one place a PM work-item change reaches every view that shows the item
 * (Islestone module A3; Islestone's `work-item-cache.ts`, same licensor: the
 * list, the detail, the timeline (A15), the calendar (A17), the workload
 * (A21c) and a page's chips (A26c)). Every view reads through the same hooks
 * (`useWorkItemList`, the detail's read), which keep their data in the one SWR
 * cache; this module is how a mutation, or a change notice (A28b), writes into it.
 *
 *   - `applyRow(row)` puts a row where it belongs in every loaded list: out of
 *     the lists it no longer matches, into the ones it now matches at its
 *     order, in place where the client cannot tell. The server's answer then
 *     replaces the optimistic row, so the server's `sortKey` and `version` win.
 *   - `removeRow(id)` takes it out of every list, once it is deleted. Until
 *     then, while the undo toast is open, `itemsLeftOut` keeps it out of what
 *     every view shows, however often the view is read again (#6731).
 *   - `revalidateLists()` / `revalidateItem(id)` re-read after a rollback or a
 *     bulk change, so what is on screen is what the server holds.
 *   - `placeDates` changes the dates every mounted timeline and calendar shows
 *     (a change that is being sent).
 *   - Every one of them reads each mounted workload again: allocation is the
 *     server's to compute, so nothing is placed in that cache.
 *
 * `useSWRInfinite` keeps its pages under a `$inf$` key that SWR's
 * filter-`mutate` skips, so each list registers its own `mutate` here while it
 * is mounted.
 */
import { useMemo } from 'react';
import { useSWRConfig } from 'swr';

import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { placeRowInCalendar, removeRowFromCalendar, withCalendarDates, type CalendarResponse } from '@/lib/pm/work-items/calendar';
import { placeRowInTimeline, removeRowFromTimeline, withRowDates, type TimelineData, type TimelineDateChange } from '@/lib/pm/work-items/timeline';
import type { WorkItemDetailData, WorkItemPage, WorkItemRow } from '@/lib/pm/work-items/types';
import type { PendingRemoval } from '@/lib/hooks/pending-removals';

import { clientOrdered, compareRows, rowBelongs, type WorkItemListFilters } from './list-filters';

export interface RegisteredList {
    filters: WorkItemListFilters;
    /** The list route's tenant-relative path (`/pm/work-items`, or an item's `/sub-items`). */
    path: string;
    /** The loaded pages now, or `undefined` before the first answer. */
    pages: () => WorkItemPage[] | undefined;
    /** Apply a change to the list's pages without a refetch. */
    update: (fn: (pages: WorkItemPage[]) => WorkItemPage[]) => void;
    /** Refetch the list's loaded pages. */
    revalidate: () => void;
}

const lists = new Set<RegisteredList>();

/**
 * A mounted timeline (A15, `useWorkItemTimeline`). A write places the row in
 * its cached read, and the hook runs the scheduling engine again over the new
 * answer (the read carries no engine result); a row the timeline does not
 * hold, or a bulk change, reads it again.
 */
export interface RegisteredTimeline {
    /** The list filters the timeline was read with. */
    filters: WorkItemListFilters;
    /** The cached read now, or `undefined` before the first answer. */
    current: () => TimelineData | undefined;
    /** Apply a change to the cached timeline; `fn` answers `null` when it cannot place the change. */
    update: (fn: (current: TimelineData) => TimelineData | null) => void;
    revalidate: () => void;
}

const timelines = new Set<RegisteredTimeline>();

/** Register a mounted timeline; returns the unregister function. */
export function registerWorkItemTimeline(timeline: RegisteredTimeline): () => void {
    timelines.add(timeline);
    return () => {
        timelines.delete(timeline);
    };
}

/**
 * A mounted calendar (A17, `useWorkItemCalendar`). A write places the row in
 * its cached read when it holds it (`placeRowInCalendar`, with the list's own
 * `rowBelongs` for its filters); a row it does not hold that may now be due in
 * its window, or a bulk change, reads it again.
 */
export interface RegisteredCalendar {
    /** The list filters the calendar was read with. */
    filters: WorkItemListFilters;
    /** The cached read now, or `undefined` before the first answer. */
    current: () => CalendarResponse | undefined;
    /** Apply a change to the cached calendar; `fn` answers `null` when it cannot place the change. */
    update: (fn: (current: CalendarResponse) => CalendarResponse | null) => void;
    revalidate: () => void;
}

const calendars = new Set<RegisteredCalendar>();

/** Register a mounted calendar; returns the unregister function. */
export function registerWorkItemCalendar(calendar: RegisteredCalendar): () => void {
    calendars.add(calendar);
    return () => {
        calendars.delete(calendar);
    };
}

/** A mounted workload read (A21c, `use-workload.ts`): the server computes allocation, so a write only reads it again. */
export interface RegisteredWorkload {
    revalidate: () => void;
}

const workloads = new Set<RegisteredWorkload>();

/** Register a mounted workload read; returns the unregister function. */
export function registerWorkload(workload: RegisteredWorkload): () => void {
    workloads.add(workload);
    return () => {
        workloads.delete(workload);
    };
}

function revalidateWorkloads(): void {
    for (const workload of workloads) workload.revalidate();
}

/**
 * A mounted refs read (A26c, `useWorkItemRefs`: a page's chips and embeds): a
 * change of an item it names reads it again, so a chip shows the current key,
 * title, state and dates.
 */
export interface RegisteredRefs {
    holds: (id: string) => boolean;
    revalidate: () => void;
}

const refReads = new Set<RegisteredRefs>();

/** Register a mounted refs read; returns the unregister function. */
export function registerWorkItemRefs(refs: RegisteredRefs): () => void {
    refReads.add(refs);
    return () => {
        refReads.delete(refs);
    };
}

function revalidateRefsOf(id: string): void {
    for (const refs of refReads) if (refs.holds(id)) refs.revalidate();
}

/** Every mounted read a change notice may reach (A28b, `live-work-items.ts`); the workload is not one (decision 429). */
export function liveSurfaces(): { lists: RegisteredList[]; timelines: RegisteredTimeline[]; calendars: RegisteredCalendar[]; refs: RegisteredRefs[] } {
    return { lists: [...lists], timelines: [...timelines], calendars: [...calendars], refs: [...refReads] };
}

/** Register a mounted list; returns the unregister function. */
export function registerWorkItemList(list: RegisteredList): () => void {
    lists.add(list);
    return () => {
        lists.delete(list);
    };
}

/** The lists mounted now (tests read it). */
export function registeredWorkItemListCount(): number {
    return lists.size;
}

function withoutRow(pages: WorkItemPage[], id: string): { pages: WorkItemPage[]; at: { page: number; index: number } | null; previous: WorkItemRow | null } {
    let at: { page: number; index: number } | null = null;
    let previous: WorkItemRow | null = null;
    const next = pages.map((page, p) => {
        const index = page.items.findIndex((r) => r.id === id);
        if (index === -1) return page;
        at = { page: p, index };
        previous = page.items[index]!;
        return { ...page, items: page.items.filter((r) => r.id !== id) };
    });
    return { pages: next, at, previous };
}

/**
 * Place `row` in a list's pages (pure). A row that sorts after everything
 * loaded while more pages exist is left for the next page. A row that came
 * without custom-field values (a read across projects, A5c), without its
 * files' count (a write's answer, A31c) or without its agent (a refused
 * write's row, 6.3b) keeps what the list's own row held; a
 * sort the client cannot evaluate (A5b: created, due, priority, key, a field)
 * keeps the row where it was, and the next revalidation settles it.
 */
export function placeRow(pages: WorkItemPage[], filters: WorkItemListFilters, incoming: WorkItemRow, belongs: 'yes' | 'no' | 'unknown' = rowBelongs(filters, incoming)): WorkItemPage[] {
    const { pages: removed, at, previous } = withoutRow(pages, incoming.id);
    const held = previous as WorkItemRow | null;
    const row = {
        ...incoming,
        ...(!incoming.customFields && held?.customFields ? { customFields: held.customFields } : {}),
        ...(incoming.attachmentCount === undefined && held?.attachmentCount !== undefined ? { attachmentCount: held.attachmentCount } : {}),
        ...(incoming.delegate === undefined && held?.delegate !== undefined ? { delegate: held.delegate } : {}),
    };
    if (belongs === 'no') return removed;
    if (belongs === 'unknown' || !clientOrdered(filters.order, filters.dir)) {
        if (!at) return removed;
        const { page, index } = at;
        return removed.map((p, i) => (i === page ? { ...p, items: [...p.items.slice(0, index), row, ...p.items.slice(index)] } : p));
    }
    for (let p = 0; p < removed.length; p++) {
        const page = removed[p]!;
        const index = page.items.findIndex((r) => compareRows(filters.order, row, r, filters.dir) < 0);
        if (index !== -1) return removed.map((pg, i) => (i === p ? { ...pg, items: [...pg.items.slice(0, index), row, ...pg.items.slice(index)] } : pg));
    }
    const last = removed[removed.length - 1];
    if (!last) return [{ items: [row], pageInfo: { hasNextPage: false } }];
    if (last.pageInfo.hasNextPage) return removed;
    return removed.map((pg, i) => (i === removed.length - 1 ? { ...pg, items: [...pg.items, row] } : pg));
}

export function removeRowFromPages(pages: WorkItemPage[], id: string): WorkItemPage[] {
    return withoutRow(pages, id).pages;
}

/** A read that shows items as rows: a list with its filters, an item's sub-items, a timeline, a calendar. Not an item's own read. */
const ITEM_ROWS = /^(?:\/(?:timeline|calendar|[^/?]+\/sub-items))?(?:\?|$)/;

/** One change made to the rows of every view for as long as the undo toast is open; `items` is `/pm/work-items` with its tenant. */
export function inEveryView(items: string, change: { page: (page: WorkItemPage) => WorkItemPage; timeline: (data: TimelineData) => TimelineData; calendar: (data: CalendarResponse) => CalendarResponse }): PendingRemoval {
    return {
        key: (key) => key.startsWith(items) && ITEM_ROWS.test(key.slice(items.length)),
        without: (answer: unknown) => {
            if (typeof answer !== 'object' || answer === null) return answer;
            if ('edges' in answer) return change.timeline(answer as TimelineData);
            if ('pageInfo' in answer) return change.page(answer as WorkItemPage);
            return 'items' in answer ? change.calendar(answer as CalendarResponse) : answer;
        },
    };
}

/** Items that are about to be deleted, out of every view. */
export function itemsLeftOut(items: string, ids: readonly string[]): PendingRemoval {
    const gone = new Set(ids);
    return inEveryView(items, {
        page: (page) => ({ ...page, items: page.items.filter((r) => !gone.has(r.id)) }),
        timeline: (data) => ids.reduce((left, id) => removeRowFromTimeline(left, id) ?? left, data),
        calendar: (data) => ids.reduce((left, id) => removeRowFromCalendar(left, id) ?? left, data),
    });
}

/** The detail's SWR path for an item (tenant-relative). */
export function workItemDetailPath(id: string): string {
    return `/pm/work-items/${encodeURIComponent(id)}`;
}

export interface WorkItemCache {
    applyRow: (row: WorkItemRow, detail?: Partial<WorkItemDetailData>) => void;
    removeRow: (id: string) => void;
    /** Re-read every mounted list, or only those whose filters `match`. */
    revalidateLists: (match?: (filters: WorkItemListFilters) => boolean) => void;
    revalidateItem: (id: string) => Promise<unknown>;
    /** Revalidate one of the item's own reads (comments, watchers, …). */
    revalidatePath: (path: string) => Promise<unknown>;
    /** Write a tenant-relative key directly (the detail's sub-resources); a key whose first read is still in flight is left alone. */
    setPath: <T>(path: string, fn: (current: T | undefined) => T | undefined) => Promise<unknown>;
    /** What a tenant-relative key holds now, as it was read: also what an open undo toast leaves out of a view. */
    held: <T>(path: string) => T | undefined;
    /** Re-read every mounted timeline, calendar and workload (after a refusal, or a change the client cannot place). */
    revalidateTimelines: () => void;
    /** New dates shown in every mounted timeline and calendar at once: a change before it is sent, its undo, and the server's answer. */
    placeDates: (changes: readonly TimelineDateChange[]) => void;
}

export function useWorkItemCache(): WorkItemCache {
    const { mutate, cache } = useSWRConfig();
    const apiUrl = useTenantApiUrl();
    return useMemo<WorkItemCache>(
        () => ({
            applyRow(row, detail) {
                for (const list of lists) list.update((pages) => placeRow(pages, list.filters, row));
                for (const timeline of timelines) timeline.update((current) => placeRowInTimeline(current, row));
                for (const calendar of calendars) calendar.update((current) => placeRowInCalendar(current, row, rowBelongs(calendar.filters, row)));
                revalidateWorkloads();
                revalidateRefsOf(row.id);
                // Only a detail that is loaded: SWR drops an in-flight fetch's
                // answer when its key is mutated after the fetch began.
                const key = apiUrl(workItemDetailPath(row.id));
                if (cache.get(key)?.data === undefined) return;
                void mutate<WorkItemDetailData>(key, (current) => (current ? { ...current, ...row, ...detail } : current), { revalidate: false });
            },
            removeRow(id) {
                for (const list of lists) list.update((pages) => removeRowFromPages(pages, id));
                for (const timeline of timelines) timeline.update((current) => removeRowFromTimeline(current, id));
                for (const calendar of calendars) calendar.update((current) => removeRowFromCalendar(current, id) ?? current);
                revalidateWorkloads();
                revalidateRefsOf(id);
            },
            revalidateLists(match) {
                for (const list of lists) if (!match || match(list.filters)) list.revalidate();
                // A timeline and a calendar read their whole scope: any change a list re-reads for may move them.
                for (const timeline of timelines) timeline.revalidate();
                for (const calendar of calendars) calendar.revalidate();
                revalidateWorkloads();
            },
            revalidateItem(id) {
                return mutate(apiUrl(workItemDetailPath(id)));
            },
            revalidatePath(path) {
                return mutate(apiUrl(path));
            },
            setPath<T>(path: string, fn: (current: T | undefined) => T | undefined) {
                if (cache.get(apiUrl(path))?.data === undefined) return Promise.resolve(undefined);
                return mutate<T>(apiUrl(path), fn, { revalidate: false });
            },
            held<T>(path: string) {
                return cache.get(apiUrl(path))?.data as T | undefined;
            },
            revalidateTimelines() {
                for (const timeline of timelines) timeline.revalidate();
                for (const calendar of calendars) calendar.revalidate();
                revalidateWorkloads();
            },
            placeDates(changes) {
                for (const timeline of timelines) timeline.update((current) => withRowDates(current, changes));
                for (const calendar of calendars) calendar.update((current) => withCalendarDates(current, changes));
                revalidateWorkloads();
            },
        }),
        [mutate, cache, apiUrl],
    );
}
