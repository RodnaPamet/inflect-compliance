'use client';

/**
 * A list of the fixed-asset pages read a page at a time (Inflect Business
 * P18). Later pages are kept for the path they were read for, so a changed
 * filter starts again from the first. `seed` is the page the server already
 * read, used only for the very same path.
 */
import { useCallback, useMemo, useState } from 'react';
import { apiGet } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export interface AssetSeed<T> {
    path: string | null;
    data: T | null;
}

export const seedFor = <T,>(path: string | null, seed?: AssetSeed<T>): T | undefined =>
    path !== null && seed?.path === path && seed.data ? seed.data : undefined;

export function useAssetPages<Row, Page extends { nextCursor: string | null }>(path: string | null, rowsOf: (page: Page) => readonly Row[], seed?: AssetSeed<Page>) {
    const apiUrl = useTenantApiUrl();
    const read = useTenantSWR<Page>(path, { fallbackData: seedFor(path, seed) });
    const [more, setMore] = useState<{ path: string; rows: Row[]; next: string | null } | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const [moreFailed, setMoreFailed] = useState(false);
    const extra = more && more.path === path ? more : null;
    const rows = useMemo(() => [...(read.data ? rowsOf(read.data) : []), ...(extra?.rows ?? [])], [read.data, extra, rowsOf]);
    const next = extra ? extra.next : (read.data?.nextCursor ?? null);

    const showMore = useCallback(async () => {
        if (!path || !next) return;
        setLoadingMore(true);
        setMoreFailed(false);
        try {
            const page = await apiGet<Page>(apiUrl(`${path}&cursor=${encodeURIComponent(next)}`));
            setMore({ path, rows: [...(extra?.rows ?? []), ...rowsOf(page)], next: page.nextCursor });
        } catch {
            setMoreFailed(true);
        } finally {
            setLoadingMore(false);
        }
    }, [path, next, extra, apiUrl, rowsOf]);

    const { mutate } = read;
    const reread = useCallback(() => {
        setMore(null);
        void mutate();
    }, [mutate]);

    return {
        first: read.data ?? null, rows, hasMore: next !== null, loading: read.isLoading && !read.data, failed: Boolean(read.error) || moreFailed, error: read.error,
        loadingMore, showMore, reread,
    };
}
