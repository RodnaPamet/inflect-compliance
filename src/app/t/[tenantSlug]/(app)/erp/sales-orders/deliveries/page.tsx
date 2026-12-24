import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { readErpDeliveryAttribution } from '@/app-layer/usecases/erp/delivery-outcomes';
import { listErpOutlets } from '@/app-layer/usecases/erp/outlets';
import { holdsErpInventoryKey } from '@/app-layer/usecases/erp/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { ConflictError } from '@/lib/errors/types';
import { toWire } from '@/lib/erp/ledger-ui';
import { stockDayOf } from '@/lib/erp/stock';
import { hasRegime, regimeMonths } from '../sales-orders-ui';
import { DeliveriesClient } from './DeliveriesClient';

export const dynamic = 'force-dynamic';

/**
 * What one e-shop in the alternative regime delivered in a month (Inflect
 * Business P25.3d2), for the outlet and month in the URL, read through the
 * usecase the API uses. Without a choice it opens on the first such shop and
 * this month. It reads and shows; it reports to nobody.
 */
export default async function ErpDeliveriesPage({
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
    const thisMonth = stockDayOf(new Date()).slice(0, 7);
    const outlets = (await listErpOutlets(ctx, { limit: 100 })).items.filter(hasRegime);
    const outlet = outlets.find((o) => o.id === first(sp.outlet)) ?? outlets[0] ?? null;
    const months = outlet ? regimeMonths(outlet, thisMonth) : [];
    const month = months.find((m) => m === first(sp.month)) ?? months[0] ?? null;
    // A month too large to read whole, or one the regime just left: the browser asks again and says so.
    const initial = outlet && month
        ? await readErpDeliveryAttribution(ctx, { outletId: outlet.id, month }).catch((e: unknown) => {
              if (e instanceof ConflictError) return null;
              throw e;
          })
        : null;
    return (
        <DeliveriesClient
            outlets={toWire(outlets)}
            thisMonth={thisMonth}
            initialOutletId={outlet?.id ?? null}
            initialMonth={month}
            initial={initial ? toWire(initial) : null}
            canManageOutlets={holdsErpInventoryKey(ctx, 'manage')}
        />
    );
}
