'use client';

/**
 * A list of the stock value page read a page at a time (Inflect Business P26).
 * The lists page by different keys (`cursor`, `beforeNo`, `afterLine`), so a
 * caller says how its next page is asked for. Later pages are kept for the
 * path they were read for, so a changed filter starts again from the first.
 * `seed` is the page the server already read, used only for the same path.
 */
import { useCallback, useMemo, useState } from 'react';
import { apiGet } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export interface ValueSeed<T> {
    path: string | null;
    data: T | null;
}
export const seedOf = <T,>(path: string | null, seed?: ValueSeed<T>): T | undefined => (path !== null && seed?.path === path && seed.data ? seed.data : undefined);

export interface PageShape<Page, Row> {
    param: 'cursor' | 'beforeNo' | 'afterLine';
    rows: (page: Page) => readonly Row[];
    next: (page: Page) => string | number | null;
}

/** `shape` is a constant of the module that calls this. */
export function useValuePages<Page, Row>(path: string | null, shape: PageShape<Page, Row>, seed?: ValueSeed<Page>) {
    const apiUrl = useTenantApiUrl();
    const read = useTenantSWR<Page>(path, { fallbackData: seedOf(path, seed) });
    const [more, setMore] = useState<{ path: string; rows: readonly Row[]; next: string | number | null } | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const [moreFailed, setMoreFailed] = useState(false);
    const extra = more && more.path === path ? more : null;
    const rows = useMemo(() => [...(read.data ? shape.rows(read.data) : []), ...(extra?.rows ?? [])], [read.data, extra, shape]);
    const next = extra ? extra.next : read.data ? shape.next(read.data) : null;

    const showMore = useCallback(async () => {
        if (!path || next === null) return;
        setLoadingMore(true);
        setMoreFailed(false);
        try {
            const page = await apiGet<Page>(apiUrl(`${path}${path.includes('?') ? '&' : '?'}${shape.param}=${encodeURIComponent(next)}`));
            setMore({ path, rows: [...(extra?.rows ?? []), ...shape.rows(page)], next: shape.next(page) });
        } catch {
            setMoreFailed(true);
        } finally {
            setLoadingMore(false);
        }
    }, [path, next, extra, apiUrl, shape]);

    const { mutate } = read;
    const reread = useCallback(() => {
        setMore(null);
        void mutate();
    }, [mutate]);
    return {
        first: read.data ?? null, rows, hasMore: next !== null, loading: read.isLoading && !read.data, failed: (Boolean(read.error) && !read.data) || moreFailed,
        loadingMore, showMore, reread,
    };
}
