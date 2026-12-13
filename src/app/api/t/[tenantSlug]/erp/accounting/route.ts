import { getTenantCtx } from '@/app-layer/context';
import { listErpPreviewTrialBalance } from '@/app-layer/usecases/erp/accounting-preview';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

/** The ERP preview's synthetic trial balance. Refused (404) for a workspace without ERP. */
export const GET = withApiErrorHandling(async (req, { params }: { params: Promise<{ tenantSlug: string }> }) => {
    const ctx = await getTenantCtx(await params, req);
    return jsonResponse({ trialBalance: await listErpPreviewTrialBalance(ctx), synthetic: true });
});
