import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { badRequest } from '@/lib/errors/types';
import { createCrmQuoteDocumentLink, listCrmQuoteDocumentLinks } from '@/app-layer/usecases/crm/quote-documents';
import { CrmQuoteDocumentLinkBody } from '@/app-layer/schemas/crm/quote.schemas';

/** The customer links made for a revision (P06.3a), newest first, with their state. Never a token. */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, revisionId: string }>('crm.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse({ items: await listCrmQuoteDocumentLinks(ctx, params.revisionId) });
    }),
);

/**
 * Make a customer link to the stored offer in one language (P06.3a): 1 to
 * 30 days (14 by default), by a seller who may work the deal, while
 * presenting is not paused, for the current approved or presented revision
 * or the accepted one. 201 with the link and its token, shown once; 200 for
 * the same command again, without the token; 409 `CRM_QUOTE_COMMAND_REUSED`
 * for the id with anything changed.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, revisionId: string }>('crm.deals_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmQuoteDocumentLinkBody);
        const commandId = body.commandId ?? req.headers.get('idempotency-key') ?? undefined;
        if (!commandId) {
            throw badRequest('Send a command id with the link, in the body or the Idempotency-Key header.', {
                reason: 'CRM_COMMAND_ID_REQUIRED',
            });
        }
        const result = await createCrmQuoteDocumentLink(ctx, params.revisionId, { ...body, commandId });
        return jsonResponse(result, { status: result.replayed ? 200 : 201, headers: { 'Cache-Control': 'no-store' } });
    }),
);
