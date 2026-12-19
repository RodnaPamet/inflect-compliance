'use client';

/**
 * One CRM list, read from the CRM API a page at a time (Inflect Business
 * P03.2b). The first page is the server's when the filters are the ones it
 * read with, so the list paints at once; a change of filter reads again, and
 * pages loaded for the old filters are dropped, never shown under the new.
 */
import { useCallback, useMemo, useState } from 'react';
import { apiGet } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import type { CrmPage } from './crm-ui';

export interface CrmList<T> {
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
}

export function useCrmList<T>(
    path: string,
    pageAfter: (cursor: string) => string,
    initial: { path: string; page: CrmPage<T> },
): CrmList<T> {
    const apiUrl = useTenantApiUrl();
    const first = useTenantSWR<CrmPage<T>>(path, {
        fallbackData: path === initial.path ? initial.page : undefined,
    });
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
        apiGet<CrmPage<T>>(apiUrl(pageAfter(cursor)))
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
        loading: first.isLoading,
        hasMore: cursor !== null,
        loadingMore,
        moreFailed,
        loadMore,
        reload,
    };
}
