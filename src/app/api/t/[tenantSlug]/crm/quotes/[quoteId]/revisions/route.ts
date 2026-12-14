import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { badRequest } from '@/lib/errors/types';
import { reviseCrmQuote } from '@/app-layer/usecases/crm/quotes';
import { CrmQuoteReviseBody } from '@/app-layer/schemas/crm/quote.schemas';

/**
 * Reprice a quote: the server writes its next revision and supersedes the
 * live one (P06.1). The body names the quote version the caller read and one
 * command id (`commandId`, or the `Idempotency-Key` header). The same command
 * again returns the first result (200); the id with anything changed is 409
 * `CRM_QUOTE_COMMAND_REUSED`; a stale version is 409 `CRM_STALE_VERSION`.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, quoteId: string }>('crm.deals_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmQuoteReviseBody);
        const commandId = body.commandId ?? req.headers.get('idempotency-key') ?? undefined;
        if (!commandId) {
            throw badRequest('Send a command id with the revision, in the body or the Idempotency-Key header.', {
                reason: 'CRM_COMMAND_ID_REQUIRED',
            });
        }
        const result = await reviseCrmQuote(ctx, params.quoteId, { ...body, commandId });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
