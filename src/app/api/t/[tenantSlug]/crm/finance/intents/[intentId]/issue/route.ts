import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { badRequest } from '@/lib/errors/types';
import { issueCrmInvoiceIntent } from '@/app-layer/usecases/crm/invoice-issue';
import { CrmInvoiceIssueBody } from '@/app-layer/schemas/crm/invoice-intent.schemas';

/**
 * Issue the entry through one accounting connection (P07.3). The attempt is
 * saved before anything is sent; 201 with the attempt and, when the book
 * accepted it, the invoice link; 200 for the same command again. An answer
 * that does not prove the outcome leaves the attempt UNKNOWN, and nothing
 * issues the entry again until it is reconciled.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, intentId: string }>('crm.finance_review', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmInvoiceIssueBody);
        const commandId = body.commandId ?? req.headers.get('idempotency-key') ?? undefined;
        if (!commandId) {
            throw badRequest('Send a command id with the request, in the body or the Idempotency-Key header.', {
                reason: 'CRM_COMMAND_ID_REQUIRED',
            });
        }
        const result = await issueCrmInvoiceIntent(ctx, params.intentId, { ...body, commandId });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
