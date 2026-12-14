import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { badRequest } from '@/lib/errors/types';
import { recordCrmInvoiceReference } from '@/app-layer/usecases/crm/invoice-links';
import { CrmInvoiceReferenceBody } from '@/app-layer/schemas/crm/invoice-intent.schemas';

/**
 * Attach the external invoice finance confirmed to a handed-off or linked
 * entry (P07.1). 201 `LINKED` or `IN_REVIEW` (a different reference, or one
 * another entry names, waits for a decision); 200 `UNCHANGED`, or the same
 * command again; 409 `CRM_STALE_VERSION` with the latest entry.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, intentId: string }>('crm.finance_review', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmInvoiceReferenceBody);
        const commandId = body.commandId ?? req.headers.get('idempotency-key') ?? undefined;
        if (!commandId) {
            throw badRequest('Send a command id with the reference, in the body or the Idempotency-Key header.', {
                reason: 'CRM_COMMAND_ID_REQUIRED',
            });
        }
        const result = await recordCrmInvoiceReference(ctx, params.intentId, { ...body, commandId });
        return jsonResponse(result, { status: result.replayed || result.outcome === 'UNCHANGED' ? 200 : 201 });
    }),
);
