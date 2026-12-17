import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { badRequest } from '@/lib/errors/types';
import { recordCrmInvoiceFact } from '@/app-layer/usecases/crm/invoice-status';
import { CrmInvoiceFactBody } from '@/app-layer/schemas/crm/invoice-intent.schemas';

/**
 * Record that the entry's invoice was delivered, voided, disputed or that a
 * dispute ended, or retract a fact recorded in error (P07.3b). 201 with the
 * fact, 200 for the same command again. Nothing is sent and no book is
 * touched: this records what happened.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, intentId: string }>('crm.finance_review', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmInvoiceFactBody);
        const commandId = body.commandId ?? req.headers.get('idempotency-key') ?? undefined;
        if (!commandId) {
            throw badRequest('Send a command id with the request, in the body or the Idempotency-Key header.', {
                reason: 'CRM_COMMAND_ID_REQUIRED',
            });
        }
        const result = await recordCrmInvoiceFact(ctx, params.intentId, { ...body, commandId });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
