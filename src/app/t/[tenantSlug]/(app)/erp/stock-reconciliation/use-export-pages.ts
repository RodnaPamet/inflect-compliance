'use client';

/**
 * The exports of one book, newest first, a page at a time (Inflect Business
 * P26). Pages go on by the number of the last export read, so one opened
 * meanwhile moves nothing.
 */
import { useCallback, useMemo, useState } from 'react';
import { apiGet } from '@/lib/api-client';
import { stockExportsPath, type StockExportsWire, type StockExportWire } from '@/lib/erp/costing/check-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { seedFor, type AssetSeed } from '../assets/use-asset-pages';

export function useExportPages(bookId: string | null, seed?: AssetSeed<StockExportsWire>) {
    const apiUrl = useTenantApiUrl();
    const path = bookId ? stockExportsPath(bookId) : null;
    const read = useTenantSWR<StockExportsWire>(path, { fallbackData: seedFor(path, seed) });
    const [more, setMore] = useState<{ rows: StockExportWire[]; next: number | null } | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const [moreFailed, setMoreFailed] = useState(false);
    const rows = useMemo(() => [...(read.data?.items ?? []), ...(more?.rows ?? [])], [read.data, more]);
    const next = more ? more.next : (read.data?.nextBefore ?? null);

    const showMore = useCallback(async () => {
        if (!path || next === null) return;
        setLoadingMore(true);
        setMoreFailed(false);
        try {
            const page = await apiGet<StockExportsWire>(apiUrl(`${path}&beforeNumber=${next}`));
            setMore((had) => ({ rows: [...(had?.rows ?? []), ...page.items], next: page.nextBefore }));
        } catch {
            setMoreFailed(true);
        } finally {
            setLoadingMore(false);
        }
    }, [path, next, apiUrl]);

    const { mutate } = read;
    const reread = useCallback(() => {
        setMore(null);
        void mutate();
    }, [mutate]);

    return { rows, hasMore: next !== null, loading: read.isLoading && !read.data, failed: Boolean(read.error) || moreFailed, loadingMore, showMore, reread };
}
