'use client';

/** The list of one view, for the filters in the URL (Inflect Business P25.2c). */
import { useCallback, useMemo } from 'react';
import { useFilters } from '@/components/ui/filter';
import { inventoryPath, inventoryQueryOf, type InventoryView } from '@/lib/erp/inventory-ui';
import type { ErpPage } from '../_shared/stock-types';
import { useErpList } from '../_shared/use-erp-list';
import type { InventoryViewProps } from './view-props';

export function useInventoryList<T>(view: InventoryView, initial: InventoryViewProps['initial']) {
    const { state, search } = useFilters();
    const query = useMemo(
        () => inventoryQueryOf(view, (key) => (key === 'q' ? search : (state as Record<string, string[] | undefined>)[key]?.[0])),
        [view, state, search],
    );
    const path = inventoryPath(view, query);
    const pageAfter = useCallback((cursor: string) => inventoryPath(view, query, cursor), [view, query]);
    const list = useErpList<T>(path, pageAfter, initial as unknown as { path: string; page: ErpPage<T> });
    return { list, path, query, filtered: Object.keys(query).length > 0 };
}
