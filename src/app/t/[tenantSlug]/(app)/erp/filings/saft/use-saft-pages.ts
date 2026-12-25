'use client';

/**
 * A list of the SAF-T page read a page at a time (Inflect Business P19).
 * Later pages are kept for the path they were read for, so another list
 * starts from its first page.
 */
import { useCallback, useMemo, useState } from 'react';
import { apiGet } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export function useSaftPages<Row, Page extends { items: Row[]; nextCursor: string | null }>(path: string | null) {
    const apiUrl = useTenantApiUrl();
    const read = useTenantSWR<Page>(path);
    const [more, setMore] = useState<{ path: string; items: Row[]; next: string | null } | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const [moreFailed, setMoreFailed] = useState(false);
    const extra = more && more.path === path ? more : null;
    const items = useMemo(() => [...(read.data?.items ?? []), ...(extra?.items ?? [])], [read.data, extra]);
    const next = extra ? extra.next : (read.data?.nextCursor ?? null);

    const showMore = useCallback(async () => {
        if (!path || !next) return;
        setLoadingMore(true);
        setMoreFailed(false);
        try {
            const page = await apiGet<Page>(apiUrl(`${path}&cursor=${encodeURIComponent(next)}`));
            setMore({ path, items: [...(extra?.items ?? []), ...page.items], next: page.nextCursor });
        } catch {
            setMoreFailed(true);
        } finally {
            setLoadingMore(false);
        }
    }, [path, next, extra, apiUrl]);

    const { mutate } = read;
    const reread = useCallback(() => {
        setMore(null);
        void mutate();
    }, [mutate]);

    return { first: read.data ?? null, items, hasMore: next !== null, loading: read.isLoading && !read.data, failed: Boolean(read.error) || moreFailed, loadingMore, showMore, reread };
}
