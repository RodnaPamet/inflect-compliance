import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { holdsErpInventoryKey, holdsErpKey, isErpPerson, isErpRecordId } from '@/app-layer/usecases/erp/policy';
import { listErpSalesOrders } from '@/app-layer/usecases/erp/sales-orders';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { toWire } from '@/lib/erp/ledger-ui';
import { SALES_ORDER_PAGE_SIZE, salesOrderListPath, salesOrderStatusOf } from './sales-orders-ui';
import { SalesOrdersClient } from './SalesOrdersClient';

export const dynamic = 'force-dynamic';

/**
 * ERP's sales orders (Inflect Business P25.3d2), newest first, by the status
 * in the URL. The first page is read here through the usecase the API uses;
 * the browser then asks the API for the same list. Writing an order takes the
 * sales key and a person; the customers it is written for are read
 * under the books' own key, so the button needs both.
 */
export default async function ErpSalesOrdersPage({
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
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.salesOrders.forbidden')} />;
    }
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
    const status = salesOrderStatusOf(first(sp.status));
    const page = await listErpSalesOrders(ctx, { status, limit: SALES_ORDER_PAGE_SIZE });
    const order = first(sp.order);
    return (
        <SalesOrdersClient
            initial={toWire(page)}
            initialPath={salesOrderListPath(status)}
            initialFilters={status ? { status } : {}}
            initialOrderId={order && isErpRecordId(order) ? order : null}
            canCreate={holdsErpInventoryKey(ctx, 'sales') && holdsErpKey(ctx, 'view') && isErpPerson(ctx)}
            canManageOutlets={holdsErpInventoryKey(ctx, 'manage')}
            canSetConfirmRule={holdsErpInventoryKey(ctx, 'manage') && isErpPerson(ctx)}
        />
    );
}
