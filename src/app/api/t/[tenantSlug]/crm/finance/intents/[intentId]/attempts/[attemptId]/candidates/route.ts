import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listCrmInvoiceAttemptCandidates } from '@/app-layer/usecases/crm/invoice-issue';

/**
 * The book's invoices an unknown attempt may have made (P07.3): those carrying
 * the attempt's tag, and those with the entry's currency and gross, from a
 * window that starts before the attempt was sent. The search says whether it
 * read every page; a partial search proves nothing is missing.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, intentId: string, attemptId: string }>('crm.finance_review', async (_req: NextRequest, { params }, ctx) => {
        const result = await listCrmInvoiceAttemptCandidates(ctx, params.intentId, params.attemptId);
        return jsonResponse(result);
    }),
);
