'use client';

/**
 * One ERP list read a page at a time (Inflect Business P25.3d2). The first
 * page is the server's when the path is the one it read; a change of filter
 * reads again, and pages loaded for the old filter are dropped, never shown
 * under the new.
 */
import { useCallback, useMemo, useState } from 'react';
import { apiGet } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export interface CursorPage<T> {
    items: T[];
    nextCursor: string | null;
}

export interface PagedList<T> {
    rows: T[];
    /** The first page is being read and none is on screen for this path yet. */
    loading: boolean;
    /** The first page could not be read and nothing is on screen for this path. */
    failed: boolean;
    hasMore: boolean;
    loadingMore: boolean;
    moreFailed: boolean;
    loadMore: () => void;
    /** Read the first page again, dropping any loaded after it. */
    reload: () => void;
}

export function usePagedList<T>(path: string, pageAfter: (cursor: string) => string, initial: { path: string; page: CursorPage<T> }): PagedList<T> {
    const apiUrl = useTenantApiUrl();
    const first = useTenantSWR<CursorPage<T>>(path, { fallbackData: path === initial.path ? initial.page : undefined });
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
        apiGet<CursorPage<T>>(apiUrl(pageAfter(cursor)))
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

    return {
        rows,
        loading: first.isLoading && !first.data,
        failed: Boolean(first.error) && !first.data,
        hasMore: cursor !== null,
        loadingMore,
        moreFailed,
        loadMore,
        reload,
    };
}
