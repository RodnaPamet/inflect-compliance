import { getTenantCtx } from '@/app-layer/context';
import { listCrmPreviewAccounts } from '@/app-layer/usecases/crm/accounts-preview';
import { AccountsClient } from './AccountsClient';

export const dynamic = 'force-dynamic';

/** The CRM accounts list (Inflect Business P01.3), over the synthetic preview. */
export default async function CrmAccountsPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    return <AccountsClient accounts={await listCrmPreviewAccounts(ctx)} />;
}
