import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { badRequest } from '@/lib/errors/types';
import { reconcileCrmInvoiceAttempt } from '@/app-layer/usecases/crm/invoice-issue';
import { CrmInvoiceReconcileBody } from '@/app-layer/schemas/crm/invoice-intent.schemas';

/**
 * Settle an attempt whose outcome is unknown, from the book (P07.3). 200
 * `LINKED`, `NOT_ISSUED` or `UNRESOLVED` with the reason the book gave; an
 * unresolved attempt is left as it was, and its entry stays blocked.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, intentId: string }>('crm.finance_review', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmInvoiceReconcileBody);
        const commandId = body.commandId ?? req.headers.get('idempotency-key') ?? undefined;
        if (!commandId) {
            throw badRequest('Send a command id with the request, in the body or the Idempotency-Key header.', {
                reason: 'CRM_COMMAND_ID_REQUIRED',
            });
        }
        const result = await reconcileCrmInvoiceAttempt(ctx, params.intentId, { ...body, commandId });
        return jsonResponse(result);
    }),
);
