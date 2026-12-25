'use client';

/**
 * A list of the VAT page read a page at a time (Inflect Business P17). Later
 * pages are kept for the path they were read for, so a changed filter starts
 * again from the first.
 */
import { useCallback, useMemo, useState } from 'react';
import { apiGet } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

interface TaxPage<Row> {
    rows: Row[];
    nextCursor: string | null;
}

export function useTaxPages<Row, Page extends TaxPage<Row>>(path: string | null) {
    const apiUrl = useTenantApiUrl();
    const read = useTenantSWR<Page>(path);
    const [more, setMore] = useState<{ path: string; rows: Row[]; next: string | null } | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const [moreFailed, setMoreFailed] = useState(false);
    const extra = more && more.path === path ? more : null;
    const rows = useMemo(() => [...(read.data?.rows ?? []), ...(extra?.rows ?? [])], [read.data, extra]);
    const next = extra ? extra.next : (read.data?.nextCursor ?? null);

    const showMore = useCallback(async () => {
        if (!path || !next) return;
        setLoadingMore(true);
        setMoreFailed(false);
        try {
            const page = await apiGet<Page>(apiUrl(`${path}&cursor=${encodeURIComponent(next)}`));
            setMore({ path, rows: [...(extra?.rows ?? []), ...page.rows], next: page.nextCursor });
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

    return {
        first: read.data ?? null,
        rows,
        hasMore: next !== null,
        loading: read.isLoading && !read.data,
        failed: Boolean(read.error) || moreFailed,
        error: read.error,
        loadingMore,
        showMore,
        reread,
    };
}
