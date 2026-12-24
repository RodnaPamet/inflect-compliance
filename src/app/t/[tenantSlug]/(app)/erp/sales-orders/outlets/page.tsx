import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listErpOutlets } from '@/app-layer/usecases/erp/outlets';
import { holdsErpInventoryKey } from '@/app-layer/usecases/erp/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { toWire } from '@/lib/erp/ledger-ui';
import { outletListPath } from '../sales-orders-ui';
import { OutletsClient } from './OutletsClient';

export const dynamic = 'force-dynamic';

/**
 * Where the workspace sells (Inflect Business P25.3d2): the settings view
 * behind the outlet of a sales order, for whoever manages the stock set-up.
 * Everybody else chooses among the outlets on the order itself.
 */
export default async function ErpOutletsPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!holdsErpInventoryKey(ctx, 'manage')) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.salesOrders.outlets.forbidden')} />;
    }
    const page = await listErpOutlets(ctx, { limit: 100 });
    return <OutletsClient initial={toWire(page)} initialPath={outletListPath()} />;
}
