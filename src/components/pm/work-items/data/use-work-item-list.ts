'use client';

/**
 * THE PM work-item list query (Islestone module A3; Islestone's
 * `use-work-item-list.ts`, same licensor). The list layout, each board column
 * and the sub-items table all read through it: cursor pages of
 * `GET /pm/work-items` in the one SWR cache,
 * registered with `work-item-cache.ts` so a mutation in any view, or a change
 * notice of somebody else's (A28b), reaches every loaded list.
 *
 * `keepPreviousData` is off: a failed fetch for new filters shows the error,
 * never the previous filters' rows.
 *
 * A change that reaches the list before its first read has answered is held
 * and applied to that answer (Islestone's issue #41): SWR discards the answer
 * of a read that a mutation overlapped, and a change to pages that do not
 * exist yet writes nothing. Each held change places or removes one row by id,
 * so applying it to an answer that already reflects it changes nothing.
 */
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useSWRConfig } from 'swr';
import useSWRInfinite, { unstable_serialize } from 'swr/infinite';

import { useLiveResync } from '@/components/pm/live/live-updates';
import type { ApiClientError } from '@/lib/api-client';
import { useApiGet } from '@/lib/hooks/api-reads';
import { useWithoutHeldFromPages } from '@/lib/hooks/pending-removals';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import type { WorkItemPage, WorkItemRow } from '@/lib/pm/work-items/types';

import { listQueryString, normaliseFilters, type WorkItemListFilters } from './list-filters';
import { useLiveWorkItems } from './use-live-work-items';
import { registerWorkItemList } from './work-item-cache';

export interface UseWorkItemListOptions {
    /** Page size (the API caps it at 100). */
    limit?: number;
    /** `false` skips the fetch (the SWR null-key idiom). */
    enabled?: boolean;
    /** The base path; the sub-items table reads `/pm/work-items/<id>/sub-items`. */
    path?: string;
}

export interface WorkItemListResult {
    items: WorkItemRow[];
    isLoading: boolean;
    isLoadingMore: boolean;
    error: ApiClientError | Error | undefined;
    hasMore: boolean;
    loadMore: () => void;
    revalidate: () => void;
    /** With `q` (A11c): only the most recent description and comment matches were searched. */
    contentMatchesBounded: boolean;
}

export function useWorkItemList(filters: WorkItemListFilters, options: UseWorkItemListOptions = {}): WorkItemListResult {
    const { limit = 50, enabled = true, path = '/pm/work-items' } = options;
    const apiUrl = useTenantApiUrl();
    const normalised = useMemo(() => normaliseFilters(filters), [filters]);
    const query = listQueryString(normalised, { limit: String(limit) });

    const getKey = useCallback(
        (index: number, previous: WorkItemPage | null) => {
            if (!enabled) return null;
            if (previous && !previous.pageInfo.hasNextPage) return null;
            const cursor = index === 0 ? '' : `&cursor=${encodeURIComponent(previous?.pageInfo.nextCursor ?? '')}`;
            return apiUrl(`${path}?${query}${cursor}`);
        },
        [apiUrl, enabled, path, query],
    );

    const get = useApiGet();
    const { data: read, error, isLoading, isValidating, size, setSize, mutate } = useSWRInfinite<WorkItemPage, ApiClientError | Error>(getKey, (url: string) => get<WorkItemPage>(url), {
        revalidateFirstPage: false,
        revalidateOnFocus: true,
        dedupingInterval: 5_000,
        errorRetryCount: 2,
        errorRetryInterval: 2_000,
    });

    // Without the items behind an open undo toast (#6731).
    const data = useWithoutHeldFromPages(getKey(0, null), read);

    const mutateRef = useRef(mutate);
    useEffect(() => {
        mutateRef.current = mutate;
    }, [mutate]);
    const { cache } = useSWRConfig();
    const infiniteKey = enabled ? unstable_serialize(getKey) : null;
    /** Changes that arrived before the list's first answer, oldest first. */
    const held = useRef<Array<(pages: WorkItemPage[]) => WorkItemPage[]>>([]);
    const apply = useCallback(
        (fn?: (pages: WorkItemPage[]) => WorkItemPage[]) => {
            if (!infiniteKey || cache.get(infiniteKey)?.data === undefined) {
                if (fn) held.current.push(fn);
                return;
            }
            const fns = held.current.splice(0);
            if (fn) fns.push(fn);
            if (fns.length === 0) return;
            void mutateRef.current((pages) => (pages ? fns.reduce((acc, f) => f(acc), pages) : pages), { revalidate: false });
        },
        [cache, infiniteKey],
    );
    useEffect(() => {
        held.current = [];
        if (!enabled) return undefined;
        return registerWorkItemList({
            filters: normalised,
            path,
            pages: () => (infiniteKey ? (cache.get(infiniteKey)?.data as WorkItemPage[] | undefined) : undefined),
            update: (fn) => apply(fn),
            revalidate: () => {
                void mutateRef.current();
            },
        });
    }, [enabled, normalised, apply, path, infiniteKey, cache]);
    // Live (A28b): a changed item's row is placed on its notice; after a gap the
    // pages are read again (the provider's own catch-up does not reach them).
    useLiveWorkItems(enabled);
    useLiveResync(() => {
        if (enabled) void mutateRef.current();
    });

    // The first answer is in: apply what was held for it.
    useEffect(() => {
        if (read !== undefined && held.current.length > 0) apply();
    }, [read, apply]);

    const items = useMemo(() => {
        const seen = new Set<string>();
        const out: WorkItemRow[] = [];
        for (const page of data ?? []) {
            for (const row of page.items) {
                if (seen.has(row.id)) continue;
                seen.add(row.id);
                out.push(row);
            }
        }
        return out;
    }, [data]);

    const last = data?.[data.length - 1];
    const hasMore = !!last?.pageInfo.hasNextPage;
    const isLoadingMore = isValidating && !!data && size > data.length;

    // A page asked for and not here, with nothing being read: a change overlapped its
    // read, and SWR dropped the answer. Ask again (a failed page waits for its retry).
    const pageDropped = !!data && hasMore && size > data.length && !isValidating && !error;
    useEffect(() => {
        if (pageDropped) void mutateRef.current();
    }, [pageDropped]);

    return {
        items,
        isLoading: enabled && isLoading,
        isLoadingMore,
        error,
        hasMore,
        loadMore: () => {
            if (hasMore && !isLoadingMore) void setSize(size + 1);
        },
        revalidate: () => {
            void mutate();
        },
        contentMatchesBounded: data?.[0]?.contentMatchesBounded === true,
    };
}
