'use client';

/**
 * A stock list whose API pages by cursor (Inflect Business P25.2c): the first
 * page comes from the server for the URL's filters, later pages are read on
 * request, and `reload` starts again from the first page.
 */
import { useCallback, useMemo, useState } from 'react';
import { apiGet } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import type { ErpPage } from './stock-types';

export interface ErpList<T> {
    rows: T[];
    /** The current filters' first page failed and nothing is on screen for them. */
    failed: boolean;
    /** The current filters' first page is being read and none is on screen for them yet. */
    loading: boolean;
    hasMore: boolean;
    loadingMore: boolean;
    moreFailed: boolean;
    loadMore: () => void;
    /** Read the current filters' first page again, dropping any loaded after it. */
    reload: () => void;
    /** How many the server holds back, because the reader may not see them. */
    withheld: number;
}

export function useErpList<T>(
    path: string,
    pageAfter: (cursor: string) => string,
    initial?: { path: string; page: ErpPage<T> },
): ErpList<T> {
    const apiUrl = useTenantApiUrl();
    const served = initial && path === initial.path ? initial.page : undefined;
    const first = useTenantSWR<ErpPage<T>>(path, { fallbackData: served });
    // SWR calls a list the server already sent loading until it is read again; its rows are on screen.
    const loading = first.isLoading && !served;
    const [more, setMore] = useState<{ path: string; items: T[]; cursor: string | null } | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const [moreFailed, setMoreFailed] = useState(false);
    const extra = more?.path === path ? more : null;
    const rows = useMemo(() => [...(first.data?.items ?? []), ...(extra?.items ?? [])], [first.data, extra]);
    const cursor = extra ? extra.cursor : first.data?.nextCursor ?? null;

    const loadMore = useCallback(() => {
        if (!cursor) return;
        setLoadingMore(true);
        setMoreFailed(false);
        apiGet<ErpPage<T>>(apiUrl(pageAfter(cursor)))
            .then((page) =>
                setMore((prev) => ({
                    path,
                    items: [...(prev?.path === path ? prev.items : []), ...page.items],
                    cursor: page.nextCursor,
                })),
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
        failed: Boolean(first.error) && !first.data,
        loading,
        hasMore: cursor !== null && !loading,
        loadingMore,
        moreFailed,
        loadMore,
        reload,
        withheld: first.data?.withheld ?? 0,
    };
}
