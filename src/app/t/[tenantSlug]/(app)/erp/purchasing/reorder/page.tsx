import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { holdsErpInventoryKey } from '@/app-layer/usecases/erp/policy';
import { readErpPurchasingDesk } from '@/app-layer/usecases/erp/purchasing-screens';
import { listErpReorderProposals } from '@/app-layer/usecases/erp/reorder-proposals';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { toWire } from '@/lib/erp/ledger-ui';
import { oneOf, PURCHASING_PAGE_SIZE, recordIdOf, reorderProposalListPath } from '@/lib/erp/purchasing-ui';
import { ERP_REORDER_PROPOSAL_STATUSES } from '@/lib/erp/reorder';
import { firstParam, setFilters } from '../_shared/search-params';
import { ReorderProposalsClient } from './ReorderProposalsClient';

export const dynamic = 'force-dynamic';

/**
 * What to buy next (Inflect Business P25.3d1): the reorder suggestions, each
 * with the stock figures it was made from, newest first. `proposal=<id>`
 * opens one beside the list.
 */
export default async function ErpReorderProposalsPage({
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
    const status = oneOf(ERP_REORDER_PROPOSAL_STATUSES, firstParam(sp.status));
    const supplier = recordIdOf(firstParam(sp.supplier));
    const warehouse = recordIdOf(firstParam(sp.warehouse));
    const [desk, page] = await Promise.all([
        readErpPurchasingDesk(ctx),
        listErpReorderProposals(ctx, { status, supplierId: supplier, warehouseId: warehouse, pageSize: PURCHASING_PAGE_SIZE }),
    ]);
    return (
        <ReorderProposalsClient
            desk={toWire(desk)}
            initial={toWire(page)}
            initialPath={reorderProposalListPath({ status, supplier, warehouse })}
            serverFilters={setFilters({ status, supplier, warehouse })}
            initialProposalId={recordIdOf(firstParam(sp.proposal)) ?? null}
        />
    );
}
