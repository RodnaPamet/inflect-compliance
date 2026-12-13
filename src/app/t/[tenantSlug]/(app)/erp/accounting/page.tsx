import { getTenantCtx } from '@/app-layer/context';
import { listErpPreviewTrialBalance } from '@/app-layer/usecases/erp/accounting-preview';
import { AccountingClient } from './AccountingClient';

export const dynamic = 'force-dynamic';

/** The ERP accounting list (Inflect Business P01.3): the synthetic trial balance. */
export default async function ErpAccountingPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    return <AccountingClient accounts={await listErpPreviewTrialBalance(ctx)} />;
}
