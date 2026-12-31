import { getTenantCtx } from '@/app-layer/context';
import { getErpOverview } from '@/app-layer/usecases/erp/overview';
import { holdsErpKey } from '@/app-layer/usecases/erp/policy';
import { ErpOverview } from './ErpOverview';

export const dynamic = 'force-dynamic';

/**
 * The ERP module's home: totals read from the company's posted journals.
 * Reading them takes `erp_accounting.view`. A person without it (somebody who
 * keeps only the employment records, say) still gets the page, which says so
 * and reads nothing; the rail beside it lists what they may open.
 */
export default async function ErpOverviewPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    const overview = holdsErpKey(ctx, 'view') ? await getErpOverview(ctx) : null;
    return <ErpOverview overview={overview} tenantSlug={tenantSlug} />;
}
