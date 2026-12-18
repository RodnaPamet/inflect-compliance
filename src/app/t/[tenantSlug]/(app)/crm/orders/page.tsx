import { getTenantCtx } from '@/app-layer/context';
import { listCrmSalesOrders } from '@/app-layer/usecases/crm/orders';
import { isRecordId } from '@/app-layer/usecases/crm/policy';
import { toWire } from '../quotes/quote-ui';
import { ORDER_PAGE_SIZE, orderListPath, orderListQuery } from './order-ui';
import { OrdersClient } from './OrdersClient';

export const dynamic = 'force-dynamic';

/**
 * CRM's sales orders (Inflect Business P10.1b): every order the reader may
 * see (its deal's visibility), newest first, by status. The first page is
 * read here, through the usecase the API uses, for the status in the URL;
 * the browser then asks the API for the same list. An order is opened from
 * its quote's page, never from here.
 */
export default async function CrmOrdersPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const sp = await searchParams;
    const ctx = await getTenantCtx({ tenantSlug });
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
    const query = orderListQuery({ status: first(sp.status) });
    const page = await listCrmSalesOrders(ctx, { ...query, limit: ORDER_PAGE_SIZE });
    const order = first(sp.order);
    return (
        <OrdersClient
            initial={{ items: page.items.map((item) => toWire(item)), nextCursor: page.nextCursor }}
            initialPath={orderListPath(query)}
            initialFilters={query.status ? { status: query.status } : {}}
            initialOrderId={isRecordId(order) ? order : null}
        />
    );
}
