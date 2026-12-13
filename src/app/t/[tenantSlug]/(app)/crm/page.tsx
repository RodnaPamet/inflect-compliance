import { getTenantCtx } from '@/app-layer/context';
import { getCrmPreviewOverview } from '@/app-layer/usecases/crm/accounts-preview';
import { CrmOverview } from './CrmOverview';

export const dynamic = 'force-dynamic';

/** The CRM module's dashboard (Inflect Business P01.2): counts over the synthetic preview. */
export default async function CrmOverviewPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    return <CrmOverview overview={await getCrmPreviewOverview(ctx)} tenantSlug={tenantSlug} />;
}
