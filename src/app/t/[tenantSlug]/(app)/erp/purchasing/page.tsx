import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { holdsErpInventoryKey } from '@/app-layer/usecases/erp/policy';
import { listErpPurchaseOrdersNamed, readErpPurchasingDesk } from '@/app-layer/usecases/erp/purchasing-screens';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { toWire } from '@/lib/erp/ledger-ui';
import { oneOf, PURCHASE_ORDER_STATUS_VALUES, PURCHASING_PAGE_SIZE, purchaseOrderListPath, recordIdOf } from '@/lib/erp/purchasing-ui';
import { firstParam, setFilters } from './_shared/search-params';
import { PurchaseOrdersClient } from './PurchaseOrdersClient';

export const dynamic = 'force-dynamic';

/**
 * Purchase orders (Inflect Business P25.3d1), newest first, for anybody who
 * may read this workspace's stock. The first page is read here with the
 * filters in the URL; `order=<id>` opens one order beside the list.
 */
export default async function ErpPurchaseOrdersPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const sp = await searchParams;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!holdsErpInventoryKey(ctx, 'view')) {
        const t = await getTranslations('modules.erp.purchasing');
        return <ForbiddenPage message={t('forbidden')} />;
    }
    const status = oneOf(PURCHASE_ORDER_STATUS_VALUES, firstParam(sp.status));
    const supplier = recordIdOf(firstParam(sp.supplier));
    const warehouse = recordIdOf(firstParam(sp.warehouse));
    const [desk, page] = await Promise.all([
        readErpPurchasingDesk(ctx),
        listErpPurchaseOrdersNamed(ctx, { status, supplierId: supplier, warehouseId: warehouse, limit: PURCHASING_PAGE_SIZE }),
    ]);
    return (
        <PurchaseOrdersClient
            desk={toWire(desk)}
            initial={toWire(page)}
            initialPath={purchaseOrderListPath({ status, supplier, warehouse })}
            serverFilters={setFilters({ status, supplier, warehouse })}
            initialOrderId={recordIdOf(firstParam(sp.order)) ?? null}
        />
    );
}
