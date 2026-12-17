import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { badRequest } from '@/lib/errors/types';
import { refreshCrmInvoiceBalance } from '@/app-layer/usecases/crm/invoice-status';
import { CrmInvoiceBalanceRefreshBody } from '@/app-layer/schemas/crm/invoice-intent.schemas';

/**
 * Read what the book shows is unpaid on the entry's invoice (P07.3b), through
 * the connection that issued it. 201 when the reading was recorded, 200 for
 * the same command again and for a book that could not be read or answered
 * another amount: then nothing is recorded, and the last reading stands.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, intentId: string }>('crm.finance_review', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmInvoiceBalanceRefreshBody);
        const commandId = body.commandId ?? req.headers.get('idempotency-key') ?? undefined;
        if (!commandId) {
            throw badRequest('Send a command id with the request, in the body or the Idempotency-Key header.', {
                reason: 'CRM_COMMAND_ID_REQUIRED',
            });
        }
        const result = await refreshCrmInvoiceBalance(ctx, params.intentId, { commandId });
        return jsonResponse(result, { status: result.outcome === 'RECORDED' && !result.replayed ? 201 : 200 });
    }),
);
