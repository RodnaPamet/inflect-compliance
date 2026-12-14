import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getCrmInvoiceIntent } from '@/app-layer/usecases/crm/invoice-intents';

/**
 * One finance queue entry (P06.3b): its history, the accepted revision, and
 * how the entry, the revision and the stored PDFs reconcile now. Finance
 * reads any entry; anybody else only one whose deal they see.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, intentId: string }>('crm.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCrmInvoiceIntent(ctx, params.intentId));
    }),
);
