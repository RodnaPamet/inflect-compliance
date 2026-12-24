import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { holdsErpInventoryKey } from '@/app-layer/usecases/erp/policy';
import { listErpBillMatchesNamed, listErpBillsWaitingForOrder, readErpPurchasingDesk } from '@/app-layer/usecases/erp/purchasing-screens';
import { getErpPurchasingPolicy } from '@/app-layer/usecases/erp/supplier-terms';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { toWire } from '@/lib/erp/ledger-ui';
import { BILL_MATCH_STATE_VALUES, billMatchListPath, oneOf, PURCHASING_PAGE_SIZE, recordIdOf } from '@/lib/erp/purchasing-ui';
import { firstParam, setFilters } from '../_shared/search-params';
import { BillMatchesClient } from './BillMatchesClient';

export const dynamic = 'force-dynamic';

/**
 * Suppliers' bills compared with what was ordered and received (Inflect
 * Business P25.3d1). `match=<id>` opens one comparison beside the list.
 */
export default async function ErpBillMatchesPage({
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
    const state = oneOf(BILL_MATCH_STATE_VALUES, firstParam(sp.state));
    const [desk, policy, page, waiting] = await Promise.all([
        readErpPurchasingDesk(ctx),
        getErpPurchasingPolicy(ctx),
        listErpBillMatchesNamed(ctx, { state, limit: PURCHASING_PAGE_SIZE }),
        listErpBillsWaitingForOrder(ctx),
    ]);
    return (
        <BillMatchesClient
            desk={toWire(desk)}
            initialPolicy={toWire(policy)}
            initialWaiting={toWire(waiting)}
            initial={toWire(page)}
            initialPath={billMatchListPath({ state })}
            serverFilters={setFilters({ state })}
            initialMatchId={recordIdOf(firstParam(sp.match)) ?? null}
        />
    );
}
