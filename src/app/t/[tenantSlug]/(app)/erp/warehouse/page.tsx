import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import type { RequestContext } from '@/app-layer/types';
import { erpStockAccess } from '@/app-layer/usecases/erp/inventory-screens';
import { getErpPurchaseOrder } from '@/app-layer/usecases/erp/purchase-orders';
import { getErpSalesOrder } from '@/app-layer/usecases/erp/sales-orders';
import { getErpStockTransfer } from '@/app-layer/usecases/erp/stock-transfers';
import { listErpWarehouses } from '@/app-layer/usecases/erp/warehouses';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { INVENTORY_OPTIONS_LIMIT, isInventoryId } from '@/lib/erp/inventory-ui';
import { warehouseJobOf, type WarehouseJob } from '@/lib/erp/warehouse-work-ui';
import { AppError } from '@/lib/errors/types';
import type { WorkDocument } from './DocumentField';
import { WarehouseWorkClient } from './WarehouseWorkClient';

export const dynamic = 'force-dynamic';

/** The document a link names, with the warehouse its work happens in; null when it is not here. */
async function readNamed(ctx: RequestContext, job: WarehouseJob, orderId: string | null, transferId: string | null): Promise<{ document: WorkDocument; warehouseId: string } | null> {
    try {
        if (job === 'receive' && transferId) {
            const transfer = await getErpStockTransfer(ctx, transferId);
            return { document: { kind: 'transfer', id: transfer.id }, warehouseId: transfer.toWarehouseId };
        }
        if (job === 'receive' && orderId) {
            const order = await getErpPurchaseOrder(ctx, orderId);
            return { document: { kind: 'purchase', id: order.id }, warehouseId: order.warehouseId };
        }
        if (job === 'pick' && orderId) {
            const { order } = await getErpSalesOrder(ctx, orderId);
            return { document: { kind: 'sale', id: order.id }, warehouseId: order.warehouseId };
        }
    } catch (err) {
        if (err instanceof AppError && err.status === 404) return null;
        throw err;
    }
    return null;
}

/**
 * Warehouse work (Inflect Business P25.2c): receive, pick and send out,
 * transfer and find by barcode, on a phone. `?job=receive|pick|transfer|find`
 * with `&order=<id>` (the purchase order to receive, the sales order to pick)
 * or `&transfer=<id>` opens that work. Reading takes `erp_inventory.view`,
 * the jobs that move stock `erp_inventory.warehouse`; only ids leave this
 * page, never a price an order carries.
 */
export default async function ErpWarehousePage({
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
    const id = (key: string) => {
        const value = sp[key];
        const one = Array.isArray(value) ? value[0] : value;
        return isInventoryId(one) ? one : null;
    };
    const job = warehouseJobOf(Array.isArray(sp.job) ? sp.job[0] : sp.job);
    const warehouses = (await listErpWarehouses(ctx, { pageSize: INVENTORY_OPTIONS_LIMIT })).items.map((w) => ({
        id: w.id, warehouseCode: w.warehouseCode, warehouseLabel: w.warehouseLabel, status: w.status, writer: w.stockAuthority?.writer ?? null,
    }));
    const named = access.warehouse ? await readNamed(ctx, job, id('order'), id('transfer')) : null;
    const usable = warehouses.filter((w) => w.status === 'ACTIVE' && w.writer === 'ERP');
    const asked = named?.warehouseId ?? id('warehouse');
    const warehouseId = (asked && warehouses.find((w) => w.id === asked)?.id) ?? (usable.length === 1 ? usable[0].id : '');

    return (
        <WarehouseWorkClient
            key={JSON.stringify([job, id('order'), id('transfer'), id('warehouse')])}
            access={access}
            warehouses={warehouses}
            initial={{ job, warehouseId, document: named?.document ?? null }}
            missing={!named && access.warehouse && Boolean(id('order') ?? id('transfer'))}
        />
    );
}
