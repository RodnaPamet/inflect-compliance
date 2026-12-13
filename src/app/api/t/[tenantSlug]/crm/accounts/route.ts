import { getTenantCtx } from '@/app-layer/context';
import { listCrmPreviewAccounts } from '@/app-layer/usecases/crm/accounts-preview';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

/** The CRM preview's synthetic accounts. Refused (404) for a workspace without CRM. */
export const GET = withApiErrorHandling(async (req, { params }: { params: Promise<{ tenantSlug: string }> }) => {
    const ctx = await getTenantCtx(await params, req);
    return jsonResponse({ accounts: await listCrmPreviewAccounts(ctx), synthetic: true });
});
