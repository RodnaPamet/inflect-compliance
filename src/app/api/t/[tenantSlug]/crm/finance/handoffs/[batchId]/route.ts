import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getCrmInvoiceHandoff } from '@/app-layer/usecases/crm/invoice-handoffs';

/** One handoff with every row as it was written (P07.1): finance reviewers only. */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, batchId: string }>('crm.finance_review', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCrmInvoiceHandoff(ctx, params.batchId));
    }),
);
