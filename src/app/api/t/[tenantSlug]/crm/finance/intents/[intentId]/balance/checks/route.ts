import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { badRequest } from '@/lib/errors/types';
import { recordCrmInvoiceBalanceCheck } from '@/app-layer/usecases/crm/invoice-status';
import { CrmInvoiceBalanceCheckBody } from '@/app-layer/schemas/crm/invoice-intent.schemas';

/**
 * Record what finance's own books show is unpaid on the entry's invoice, or
 * correct an earlier check (P07.3b). 201 with the check, 200 for the same
 * command again. The corrected check stays in the history.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, intentId: string }>('crm.finance_review', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmInvoiceBalanceCheckBody);
        const commandId = body.commandId ?? req.headers.get('idempotency-key') ?? undefined;
        if (!commandId) {
            throw badRequest('Send a command id with the request, in the body or the Idempotency-Key header.', {
                reason: 'CRM_COMMAND_ID_REQUIRED',
            });
        }
        const result = await recordCrmInvoiceBalanceCheck(ctx, params.intentId, { ...body, commandId });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
