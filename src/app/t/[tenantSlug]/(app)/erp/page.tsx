import { getTenantCtx } from '@/app-layer/context';
import { getErpPreviewOverview } from '@/app-layer/usecases/erp/accounting-preview';
import { ErpOverview } from './ErpOverview';

export const dynamic = 'force-dynamic';

/** The ERP module's dashboard (Inflect Business P01.2): totals over the synthetic trial balance. */
export default async function ErpOverviewPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    return <ErpOverview overview={await getErpPreviewOverview(ctx)} tenantSlug={tenantSlug} />;
}
