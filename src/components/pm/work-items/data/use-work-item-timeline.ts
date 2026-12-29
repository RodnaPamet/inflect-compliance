'use client';

/**
 * The timeline's read (Islestone module A15; Islestone's
 * `use-work-item-timeline.ts`, same licensor): `GET /pm/work-items/timeline`
 * with the list's filters, in the one SWR cache. It reads the whole scope at
 * once (at most 5,000 items, Islestone's decision 196), so it does not page
 * through `useWorkItemList`. The route answers the compact form (decision 419:
 * rows and relations as arrays, `timeline-wire.ts`); the fetch decodes it once
 * (`decodeTimeline`), so the cache holds the plain `TimelineData` every
 * consumer and placement reads, with no engine result (decision 418); this
 * hook answers it scheduled, the engine run once per answer
 * (`scheduleTimeline`, memoised on the answer). Its refusals (`CYCLE`,
 * `TOO_LARGE`) are in `schedule`. It registers with `work-item-cache.ts`: a
 * write in any view places the changed row in the cached read
 * (`placeRowInTimeline`) and the engine runs again over the new answer; a row
 * the timeline does not hold reads it again.
 *
 * It calls `useSWR` itself, not `useTenantSWR`: that hook has no place to
 * decode an answer, and it keeps the previous key's rows. The key is the same
 * resolved URL, the other settings are that hook's, and like it this read
 * leaves out what an open undo toast has removed.
 *
 * A 422 `TIMELINE_TOO_LARGE` is not an error to retry: `tooLarge` carries the
 * count, and the page asks to narrow the filter.
 */
import { useEffect, useMemo, useRef } from 'react';
import useSWR from 'swr';

import { ApiClientError, apiGet } from '@/lib/api-client';
import { useWithoutHeldRemovals } from '@/lib/hooks/pending-removals';
import { scheduleTimeline, TIMELINE_TOO_LARGE, type ScheduledTimeline, type TimelineData, type TimelineTooLargeDetails } from '@/lib/pm/work-items/timeline';
import { decodeTimeline, type TimelineWire } from '@/lib/pm/work-items/timeline-wire';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { listQueryString, normaliseFilters, type WorkItemListFilters } from './list-filters';
import { useLiveWorkItems } from './use-live-work-items';
import { registerWorkItemTimeline } from './work-item-cache';

export interface WorkItemTimelineResult {
    /** The read with the engine's answer over it, computed here (decision 418). */
    data: ScheduledTimeline | undefined;
    isLoading: boolean;
    error: Error | undefined;
    /** The scope holds more than the timeline shows: the count, and what was counted. */
    tooLarge: TimelineTooLargeDetails | null;
    revalidate: () => void;
}

/** The timeline's tenant-relative path for a set of list filters (the order does not apply). */
export function timelinePath(filters: WorkItemListFilters): string {
    const { order: _order, dir: _dir, ...rest } = normaliseFilters(filters);
    void _order;
    void _dir;
    const query = listQueryString(rest);
    return query ? `/pm/work-items/timeline?${query}` : '/pm/work-items/timeline';
}

function tooLargeOf(error: unknown): TimelineTooLargeDetails | null {
    if (!(error instanceof ApiClientError) || error.code !== TIMELINE_TOO_LARGE) return null;
    const d = error.details as Partial<TimelineTooLargeDetails> | undefined;
    if (!d || typeof d.count !== 'number' || typeof d.limit !== 'number') return null;
    return { reason: TIMELINE_TOO_LARGE, count: d.count, limit: d.limit, what: d.what === 'relations' ? 'relations' : 'items' };
}

const readTimeline = async (url: string): Promise<TimelineData> => decodeTimeline(await apiGet<TimelineWire>(url));

const TIMELINE_SWR = {
    revalidateOnFocus: true,
    revalidateOnReconnect: true,
    dedupingInterval: 5_000,
    errorRetryCount: 2,
    errorRetryInterval: 2_000,
    // A new filter's failure must never show the previous filter's rows.
    keepPreviousData: false,
    // A refusal for size is an answer, not a blip.
    shouldRetryOnError: (err: unknown) => tooLargeOf(err) === null,
};

export function useWorkItemTimeline(filters: WorkItemListFilters, options: { enabled?: boolean } = {}): WorkItemTimelineResult {
    const { enabled = true } = options;
    const path = useMemo(() => timelinePath(filters), [filters]);
    // The scope's filters, stable while the read's path is.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the path is the filters' identity
    const scopeFilters = useMemo(() => normaliseFilters(filters), [path]);
    const apiUrl = useTenantApiUrl();
    const key = enabled ? apiUrl(path) : null;
    const { data: read, error, isLoading, mutate } = useWithoutHeldRemovals(key, useSWR<TimelineData, Error>(key, readTimeline, TIMELINE_SWR));

    const mutateRef = useRef(mutate);
    const currentRef = useRef(read);
    useEffect(() => {
        currentRef.current = read;
    }, [read]);
    useEffect(() => {
        mutateRef.current = mutate;
    }, [mutate]);
    useEffect(() => {
        if (!enabled) return undefined;
        return registerWorkItemTimeline({
            filters: scopeFilters,
            current: () => currentRef.current,
            update: (fn) => {
                let missed = false;
                void mutateRef.current(
                    (current) => {
                        if (!current) return current;
                        const next = fn(current);
                        if (next === null) {
                            missed = true;
                            return current;
                        }
                        return next;
                    },
                    { revalidate: false },
                ).then(() => {
                    if (missed) void mutateRef.current();
                });
            },
            revalidate: () => {
                void mutateRef.current();
            },
        });
    }, [enabled, path, scopeFilters]);
    // Live (A28b): placed on a change notice; a row it did not hold reads it again.
    useLiveWorkItems(enabled);

    // Once per answer: a placed change is a new answer, and runs it again.
    const data = useMemo(() => (read ? scheduleTimeline(read) : undefined), [read]);

    const tooLarge = tooLargeOf(error);
    return {
        data,
        isLoading,
        error: error && !tooLarge ? error : undefined,
        tooLarge,
        revalidate: () => void mutate(),
    };
}
