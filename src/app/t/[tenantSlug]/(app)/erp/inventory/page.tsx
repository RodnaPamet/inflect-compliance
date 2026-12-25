import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { erpStockAccess } from '@/app-layer/usecases/erp/inventory-screens';
import { listStockCorrections } from '@/app-layer/usecases/erp/stock-corrections';
import { listStockExceptions } from '@/app-layer/usecases/erp/stock-exceptions';
import { listErpStockItems } from '@/app-layer/usecases/erp/stock-items';
import { listErpStockOverview } from '@/app-layer/usecases/erp/stock-overview';
import { listErpStockMovements } from '@/app-layer/usecases/erp/stock-reads';
import { listErpStockTransfers } from '@/app-layer/usecases/erp/stock-transfers';
import { listErpWarehouses } from '@/app-layer/usecases/erp/warehouses';
import type { RequestContext } from '@/app-layer/types';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import {
    INVENTORY_OPTIONS_LIMIT, INVENTORY_PAGE_SIZE, inventoryPath, inventoryQueryOf, inventoryViewOf, isInventoryId,
    type InventoryQuery, type InventoryView,
} from '@/lib/erp/inventory-ui';
import { toWire } from '@/lib/erp/ledger-ui';
import { InventoryClient, type InventoryFirstPage } from './InventoryClient';

export const dynamic = 'force-dynamic';

/** The first page of the asked view, through the usecase its API uses. */
async function readFirstPage(ctx: RequestContext, view: InventoryView, query: InventoryQuery) {
    const page = { pageSize: INVENTORY_PAGE_SIZE };
    const warehouseId = query.warehouse;
    switch (view) {
        case 'stock': return listErpStockOverview(ctx, { ...page, warehouseId, q: query.q });
        case 'movements': return listErpStockMovements(ctx, { ...page, warehouseId, kind: query.kind as never });
        case 'transfers': return listErpStockTransfers(ctx, { ...page, warehouseId, status: query.status as never });
        case 'exceptions': return listStockExceptions(ctx, { ...page, warehouseId, state: query.state as never });
        case 'corrections': return listStockCorrections(ctx, { ...page, warehouseId, status: query.status as never });
        case 'warehouses': return listErpWarehouses(ctx, { ...page, status: query.status as never });
        case 'items': return listErpStockItems(ctx, { ...page, status: query.status as never, q: query.q });
    }
}

/**
 * Stock (Inflect Business P25.2c): what every warehouse holds and everything
 * that moved, corrected or still waits for somebody, one view at a time
 * (`?view=`), with its filters and the open record (`?open=`) in the URL.
 * Read under `erp_inventory.view`; no price or cost is read on this page.
 */
export default async function ErpInventoryPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const sp = await searchParams;
    const ctx = await getTenantCtx({ tenantSlug });
    const access = erpStockAccess(ctx);
    if (!access.view) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.inventory.forbidden')} />;
    }
    const first = (key: string) => {
        const value = sp[key];
        return (Array.isArray(value) ? value[0] : value) ?? null;
    };
    const view = inventoryViewOf(first('view'));
    const query = inventoryQueryOf(view, first);
    const warehouses = (await listErpWarehouses(ctx, { pageSize: INVENTORY_OPTIONS_LIMIT })).items;
    // A warehouse the workspace does not hold is no filter: the list says so by being whole.
    if (query.warehouse && !warehouses.some((w) => w.id === query.warehouse)) delete query.warehouse;
    const page = toWire(await readFirstPage(ctx, view, query)) as InventoryFirstPage;
    const open = first('open');

    return (
        <InventoryClient
            key={view}
            view={view}
            access={access}
            warehouses={warehouses.map((w) => ({
                id: w.id, warehouseCode: w.warehouseCode, warehouseLabel: w.warehouseLabel, status: w.status, writer: w.stockAuthority?.writer ?? null,
            }))}
            initial={{ path: inventoryPath(view, query), page }}
            serverFilters={Object.fromEntries(Object.entries(query).filter((e): e is [string, string] => Boolean(e[1])))}
            initialOpen={isInventoryId(open) ? open : null}
        />
    );
}
