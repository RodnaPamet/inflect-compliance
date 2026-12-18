import { getTenantCtx } from '@/app-layer/context';
import { getCrmOverview } from '@/app-layer/usecases/crm/overview';
import { holdsCrmKey, isCrmFinanceReviewer, isCrmSuppressionReader } from '@/app-layer/usecases/crm/policy';
import { CrmOverview } from './CrmOverview';

export const dynamic = 'force-dynamic';

/**
 * The CRM module's home (Inflect Business P03.2b): counts over the records the
 * caller may see, and the ways into the lead inbox, the customers and search;
 * for a finance reviewer, the finance queue (P06.3d).
 */
export default async function CrmOverviewPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    return (
        <CrmOverview
            overview={await getCrmOverview(ctx)}
            managesTeam={holdsCrmKey(ctx, 'team_manage')}
            reviewsFinance={isCrmFinanceReviewer(ctx)}
            readsMarketing={isCrmSuppressionReader(ctx)}
        />
    );
}
