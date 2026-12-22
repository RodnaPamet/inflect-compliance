import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { holdsErpInventoryKey } from '@/app-layer/usecases/erp/policy';
import { readErpPurchasingDesk } from '@/app-layer/usecases/erp/purchasing-screens';
import { listErpSupplierItemTerms } from '@/app-layer/usecases/erp/supplier-terms';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { toWire } from '@/lib/erp/ledger-ui';
import { activeOf, oneOf, PURCHASING_PAGE_SIZE, PURCHASING_USE_VALUES, recordIdOf, supplierTermListPath } from '@/lib/erp/purchasing-ui';
import { firstParam, setFilters } from '../_shared/search-params';
import { SupplierTermsClient } from './SupplierTermsClient';

export const dynamic = 'force-dynamic';

/** What each supplier sells an item for (Inflect Business P25.3d1): price, unit, smallest order and lead time. */
export default async function ErpSupplierTermsPage({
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
    const use = oneOf(PURCHASING_USE_VALUES, firstParam(sp.use));
    const supplier = recordIdOf(firstParam(sp.supplier));
    const active = activeOf(use);
    const [desk, page] = await Promise.all([
        readErpPurchasingDesk(ctx),
        listErpSupplierItemTerms(ctx, { supplierId: supplier, active: active === undefined ? undefined : active === 'true', pageSize: PURCHASING_PAGE_SIZE }),
    ]);
    return (
        <SupplierTermsClient
            desk={toWire(desk)}
            initial={toWire(page)}
            initialPath={supplierTermListPath({ use, supplier })}
            serverFilters={setFilters({ use, supplier })}
        />
    );
}
