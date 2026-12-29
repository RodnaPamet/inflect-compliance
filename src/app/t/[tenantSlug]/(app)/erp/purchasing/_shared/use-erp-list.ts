'use client';

/**
 * One purchasing list, read from the ERP API a page at a time (Inflect
 * Business P25.3d1). The first page is the server's when the filters are the
 * ones it read with, so the list paints at once; a change of filter reads
 * again, and pages loaded for the old filters are dropped.
 */
import { useCallback, useMemo, useState } from 'react';
import { apiGet } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export interface ErpPage<T> {
    items: T[];
    nextCursor: string | null;
}

export interface ErpList<T> {
    rows: T[];
    /** The current filters' first page could not be read and nothing is on screen for them. */
    failed: boolean;
    loading: boolean;
    hasMore: boolean;
    loadingMore: boolean;
    moreFailed: boolean;
    loadMore: () => void;
    /** Read the first page again, dropping any loaded after it. */
    reload: () => void;
}

export function useErpList<T>(
    path: string,
    pageAfter: (cursor: string) => string,
    initial: { path: string; page: ErpPage<T> },
): ErpList<T> {
    const apiUrl = useTenantApiUrl();
    // Another filter's rows are never shown as this one's while it is read.
    const first = useTenantSWR<ErpPage<T>>(path, { fallbackData: path === initial.path ? initial.page : undefined, keepPreviousData: false });
    const [more, setMore] = useState<{ path: string; items: T[]; cursor: string | null } | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const [moreFailed, setMoreFailed] = useState(false);
    const extra = more?.path === path ? more : null;
    const rows = useMemo(() => [...(first.data?.items ?? []), ...(extra?.items ?? [])], [first.data, extra]);
    const cursor = extra ? extra.cursor : (first.data?.nextCursor ?? null);

    const loadMore = useCallback(() => {
        if (!cursor) return;
        setLoadingMore(true);
        setMoreFailed(false);
        apiGet<ErpPage<T>>(apiUrl(pageAfter(cursor)))
            .then((page) =>
                setMore((prev) => ({ path, items: [...(prev?.path === path ? prev.items : []), ...page.items], cursor: page.nextCursor })),
            )
            .catch(() => setMoreFailed(true))
            .finally(() => setLoadingMore(false));
    }, [cursor, apiUrl, pageAfter, path]);

    const { mutate } = first;
    const reload = useCallback(() => {
        setMore(null);
        void mutate();
    }, [mutate]);

    return { rows, failed: Boolean(first.error) && !first.data, loading: first.isLoading && !first.data, hasMore: cursor !== null, loadingMore, moreFailed, loadMore, reload };
}
