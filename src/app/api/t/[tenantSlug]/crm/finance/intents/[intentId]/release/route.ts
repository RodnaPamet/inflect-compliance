import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { badRequest } from '@/lib/errors/types';
import { releaseCrmInvoiceIntent } from '@/app-layer/usecases/crm/invoice-intents';
import { CrmInvoiceIntentReleaseBody } from '@/app-layer/schemas/crm/invoice-intent.schemas';

/**
 * Release a held entry back to the queue (P06.3b): a person holding
 * `crm.finance_review`. 201 with the entry and the step; 200 for the same
 * command again; 409 `CRM_STALE_VERSION` with the latest entry.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, intentId: string }>('crm.finance_review', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmInvoiceIntentReleaseBody);
        const commandId = body.commandId ?? req.headers.get('idempotency-key') ?? undefined;
        if (!commandId) {
            throw badRequest('Send a command id with the step, in the body or the Idempotency-Key header.', {
                reason: 'CRM_COMMAND_ID_REQUIRED',
            });
        }
        const result = await releaseCrmInvoiceIntent(ctx, params.intentId, { ...body, commandId });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
