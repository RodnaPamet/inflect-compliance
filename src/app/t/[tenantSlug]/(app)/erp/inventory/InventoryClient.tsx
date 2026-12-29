'use client';

/**
 * The stock page's frame (Inflect Business P25.2c): one bar of sections over
 * seven views. A section is a navigation (`?view=`), so the server reads the
 * first page of the one asked for and the others cost nothing. The open
 * record (`?open=`) is written in place, so a link to a record opens it and
 * closing it leaves the list as it was.
 */
import { useCallback, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { FilterProvider, useFilterContext } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ToggleGroup } from '@/components/ui/toggle-group';
import type { ErpStockAccess } from '@/app-layer/usecases/erp/inventory-screens';
import { INVENTORY_FILTER_KEYS, INVENTORY_VIEWS, inventoryViewOf, type InventoryView } from '@/lib/erp/inventory-ui';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantContext } from '@/lib/tenant-context-provider';
import type { ErpPage, WarehouseChoice } from '../_shared/stock-types';
import { useErpT } from '../_shared/use-erp-ui';
import { buildErpInventoryFilters } from './filter-defs';
import { StockView } from './StockView';
import type { InventoryViewProps } from './view-props';

const VIEWS: Record<Exclude<InventoryView, 'stock'>, React.ComponentType<InventoryViewProps>> = {
    movements: dynamic(() => import('./MovementsView').then((m) => m.MovementsView)),
    transfers: dynamic(() => import('./TransfersView').then((m) => m.TransfersView)),
    exceptions: dynamic(() => import('./ExceptionsView').then((m) => m.ExceptionsView)),
    corrections: dynamic(() => import('./CorrectionsView').then((m) => m.CorrectionsView)),
    warehouses: dynamic(() => import('./WarehousesView').then((m) => m.WarehousesView)),
    items: dynamic(() => import('./ItemsView').then((m) => m.ItemsView)),
};

/** The first page of whichever view the server read. */
export type InventoryFirstPage = ErpPage<never> & Record<string, unknown>;

interface Props {
    view: InventoryView;
    access: ErpStockAccess;
    warehouses: WarehouseChoice[];
    initial: { path: string; page: InventoryFirstPage };
    serverFilters: Record<string, string>;
    initialOpen: string | null;
}

/** The open record, kept in the URL without reading the page again. */
function useOpenRecord(initialOpen: string | null) {
    const [open, setOpen] = useState(initialOpen);
    const show = useCallback((id: string | null) => {
        const url = new URL(window.location.href);
        if (id) url.searchParams.set('open', id);
        else url.searchParams.delete('open');
        window.history.replaceState(window.history.state, '', url.toString());
        setOpen(id);
    }, []);
    return [open, show] as const;
}

export function InventoryClient({ view, access, warehouses, initial, serverFilters, initialOpen }: Props) {
    const t = useErpT();
    const tGroup = useTranslations('common.filterGroups');
    const push = useGuardedPush();
    const { tenantSlug } = useTenantContext();
    const defs = useMemo(
        () => buildErpInventoryFilters(t, (k) => tGroup(k as Parameters<typeof tGroup>[0]), view, warehouses),
        [t, tGroup, view, warehouses],
    );
    const filterKeys = useMemo(() => [...INVENTORY_FILTER_KEYS[view]], [view]);
    // Stated, not read from the address bar: while a section opens, the bar still shows the one being left.
    const initialState = useMemo(
        () => Object.fromEntries(filterKeys.flatMap((k) => (serverFilters[k] ? [[k, [serverFilters[k]]]] : []))),
        [filterKeys, serverFilters],
    );
    const filterCtx = useFilterContext(defs, filterKeys, { serverFilters, initialState });
    const [open, setOpen] = useOpenRecord(initialOpen);

    const sections = (
        <div className="space-y-default">
            <ToggleGroup
                size="sm"
                ariaLabel={t('erp.inventory.sections')}
                selected={view}
                selectAction={(next) => {
                    // The warehouse goes along to a section that filters by one; nothing else means the same there.
                    const target = inventoryViewOf(next);
                    const warehouse = INVENTORY_FILTER_KEYS[target].includes('warehouse') ? filterCtx.state.warehouse?.[0] : undefined;
                    if (target !== view) push(`/t/${tenantSlug}/erp/inventory?view=${target}${warehouse ? `&warehouse=${encodeURIComponent(warehouse)}` : ''}`);
                }}
                options={INVENTORY_VIEWS.map((v) => ({ value: v, id: `erp-inventory-view-${v}`, label: t(`erp.inventory.view.${v}`) }))}
            />
            {!access.writesActive && (
                <InlineNotice variant="warning" id="erp-inventory-paused">{t('erp.inventory.paused')}</InlineNotice>
            )}
        </div>
    );
    const shared: InventoryViewProps = { access, warehouses, defs, sections, initial, open, onOpen: setOpen };
    const View = view === 'stock' ? StockView : VIEWS[view];
    return (
        <FilterProvider value={filterCtx}>
            <View {...shared} />
        </FilterProvider>
    );
}
