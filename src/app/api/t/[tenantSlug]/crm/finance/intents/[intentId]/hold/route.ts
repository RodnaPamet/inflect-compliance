import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { badRequest } from '@/lib/errors/types';
import { holdCrmInvoiceIntent } from '@/app-layer/usecases/crm/invoice-intents';
import { CrmInvoiceIntentHoldBody } from '@/app-layer/schemas/crm/invoice-intent.schemas';

/**
 * Hold a queued entry for review with a closed reason (P06.3b): the deal's
 * owner or a sales manager, or finance. 201 with the entry and the step; 200
 * for the same command again; 409 `CRM_STALE_VERSION` with the latest entry.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, intentId: string }>('crm.view', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmInvoiceIntentHoldBody);
        const commandId = body.commandId ?? req.headers.get('idempotency-key') ?? undefined;
        if (!commandId) {
            throw badRequest('Send a command id with the step, in the body or the Idempotency-Key header.', {
                reason: 'CRM_COMMAND_ID_REQUIRED',
            });
        }
        const result = await holdCrmInvoiceIntent(ctx, params.intentId, { ...body, commandId });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
