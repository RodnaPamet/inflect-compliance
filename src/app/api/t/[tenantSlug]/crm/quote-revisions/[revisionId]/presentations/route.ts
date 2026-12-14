import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { badRequest } from '@/lib/errors/types';
import { listCrmQuotePresentations, logCrmQuotePresentation } from '@/app-layer/usecases/crm/quote-presentations';
import { CrmQuotePresentationBody } from '@/app-layer/schemas/crm/quote.schemas';

/** The presentation log of a revision (P06.3a), newest first. */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, revisionId: string }>('crm.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse({ items: await listCrmQuotePresentations(ctx, params.revisionId) });
    }),
);

/**
 * Record one presentation of the current approved or presented revision
 * (P06.3a): how, when, to whom, and the stored document or link handed over.
 * The first entry on an approved revision is also its PRESENT decision.
 * Nothing is sent. 201 with the entry and the revision; 200 for the same
 * command again; 409 `CRM_QUOTE_PRESENTATION_PAUSED` while presenting is
 * paused, `CRM_QUOTE_HASH_CHANGED` when the revision is not the one read.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, revisionId: string }>('crm.deals_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmQuotePresentationBody);
        const commandId = body.commandId ?? req.headers.get('idempotency-key') ?? undefined;
        if (!commandId) {
            throw badRequest('Send a command id with the entry, in the body or the Idempotency-Key header.', {
                reason: 'CRM_COMMAND_ID_REQUIRED',
            });
        }
        const result = await logCrmQuotePresentation(ctx, params.revisionId, { ...body, commandId });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
