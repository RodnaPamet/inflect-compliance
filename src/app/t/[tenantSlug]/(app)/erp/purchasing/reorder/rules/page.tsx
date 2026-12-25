import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { holdsErpInventoryKey } from '@/app-layer/usecases/erp/policy';
import { readErpPurchasingDesk } from '@/app-layer/usecases/erp/purchasing-screens';
import { listErpReorderRules } from '@/app-layer/usecases/erp/reorder-rules';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { toWire } from '@/lib/erp/ledger-ui';
import { activeOf, oneOf, PURCHASING_PAGE_SIZE, PURCHASING_USE_VALUES, recordIdOf, reorderRuleListPath } from '@/lib/erp/purchasing-ui';
import { firstParam, setFilters } from '../../_shared/search-params';
import { ReorderRulesClient } from './ReorderRulesClient';

export const dynamic = 'force-dynamic';

/** The reorder rules (Inflect Business P25.3d1): when an item runs low in a warehouse, and how much to buy from whom. */
export default async function ErpReorderRulesPage({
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
    const warehouse = recordIdOf(firstParam(sp.warehouse));
    const active = activeOf(use);
    const [desk, page] = await Promise.all([
        readErpPurchasingDesk(ctx),
        listErpReorderRules(ctx, {
            supplierId: supplier, warehouseId: warehouse, active: active === undefined ? undefined : active === 'true', pageSize: PURCHASING_PAGE_SIZE,
        }),
    ]);
    return (
        <ReorderRulesClient
            desk={toWire(desk)}
            initial={toWire(page)}
            initialPath={reorderRuleListPath({ use, supplier, warehouse })}
            serverFilters={setFilters({ use, supplier, warehouse })}
        />
    );
}
