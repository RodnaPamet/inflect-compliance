import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getCrmInvoiceEvidenceChain } from '@/app-layer/usecases/crm/invoice-evidence-chain';

/**
 * The evidence chain of the finance entries (roadmap F5): which handed-off,
 * issuing, linked or in-review entries have a gap in their record. Finance
 * reviewers only. Read-only: nothing is written and no entry moves.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.finance_review', async (_req, _routeArgs, ctx) => {
        return jsonResponse(await getCrmInvoiceEvidenceChain(ctx));
    }),
);
