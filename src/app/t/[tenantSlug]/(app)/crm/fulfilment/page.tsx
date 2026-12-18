import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listCrmFulfilmentOrders } from '@/app-layer/usecases/crm/delivery-notes';
import { isCrmFulfilmentWorker, isRecordId } from '@/app-layer/usecases/crm/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { FULFILMENT_PAGE_SIZE, fulfilmentListPath, fulfilmentListQuery, toWire } from '@/lib/crm/delivery-note/screens';
import { FulfilmentClient } from './FulfilmentClient';

export const dynamic = 'force-dynamic';

/**
 * CRM's fulfilment (Inflect Business P10.3b): every confirmed order, as the
 * warehouse reads it, with no price, no discount, no account and no note.
 * Reading it takes `crm.fulfilment`, held by a person, never a key, as every
 * fulfilment route does; without it the page says so rather than showing an
 * empty list. The first page is read here, through the usecase the API uses,
 * for the status in the URL; the browser then asks the API for the same list.
 */
export default async function CrmFulfilmentPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const sp = await searchParams;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!isCrmFulfilmentWorker(ctx)) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('crm.fulfilment.forbidden')} />;
    }
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
    const query = fulfilmentListQuery({ status: first(sp.status) });
    const page = await listCrmFulfilmentOrders(ctx, { ...query, limit: FULFILMENT_PAGE_SIZE });
    const order = first(sp.order);
    return (
        <FulfilmentClient
            initial={{ items: page.items.map((item) => toWire(item)), nextCursor: page.nextCursor }}
            initialPath={fulfilmentListPath(query)}
            initialFilters={query.status ? { status: query.status } : {}}
            initialOrderId={isRecordId(order) ? order : null}
        />
    );
}
