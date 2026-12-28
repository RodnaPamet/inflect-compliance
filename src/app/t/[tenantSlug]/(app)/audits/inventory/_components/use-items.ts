'use client';

/**
 * The register, read 50 items at a time (Infleqt Audit 7a). A change of the search,
 * the order, a filter or the list reads again from the start. Until that has come
 * there is nothing: not the items of the question before it, and no "show more",
 * which would go on from where the old one ended.
 */
import { useCallback, useMemo, useState } from 'react';

import type { InventoryItemsView } from '@/app-layer/usecases/audit-inventory';
import { apiGet } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { itemsPath, type ItemsQuery } from './inventory-ui';

export function useItems(query: ItemsQuery | null) {
    const apiUrl = useTenantApiUrl();
    const path = query && itemsPath(query);
    const first = useTenantSWR<InventoryItemsView>(path, { revalidateOnFocus: false, keepPreviousData: false });
    const [further, setFurther] = useState<{ path: string; pages: InventoryItemsView[] } | null>(null);
    const [state, setState] = useState<{ path: string; now: 'loading' | 'failed' } | null>(null);
    const pages = useMemo(() => (first.data ? [first.data, ...(further && further.path === path ? further.pages : [])] : []), [first.data, further, path]);
    const items = useMemo(() => pages.flatMap((page) => page.items), [pages]);
    const last = pages.at(-1);
    const next = last?.nextAfter ?? null;
    const now = state?.path === path ? state?.now : undefined;

    const more = useCallback(async () => {
        if (query === null || path === null || next === null || now === 'loading') return;
        setState({ path, now: 'loading' });
        try {
            const page = await apiGet<InventoryItemsView>(apiUrl(itemsPath(query, next)));
            setFurther((known) => ({ path, pages: [...(known?.path === path ? known.pages : []), page] }));
            setState(null);
        } catch {
            setState({ path, now: 'failed' });
        }
    }, [query, path, next, now, apiUrl]);

    return {
        items,
        error: first.error,
        loading: first.isLoading,
        hasMore: next !== null,
        narrow: last?.narrow === true,
        namesLeftOut: first.data?.namesLeftOut === true,
        lookAlikes: first.data?.lookAlikes === true,
        more,
        loadingMore: now === 'loading',
        moreFailed: now === 'failed',
    };
}
