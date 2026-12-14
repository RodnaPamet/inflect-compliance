import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { badRequest } from '@/lib/errors/types';
import { decideCrmQuoteRevision } from '@/app-layer/usecases/crm/quote-decisions';
import { CrmQuoteDecisionBody } from '@/app-layer/schemas/crm/quote.schemas';

/**
 * Decide one step of a quote revision (P06.2): submit, approve, return,
 * present, accept or decline. The body names the action, the content hash the
 * caller read and one command id (`commandId`, or the `Idempotency-Key`
 * header). The route admits every CRM reader; the usecase then asks the
 * action's own key (`crm.deals_manage` for a seller's step,
 * `crm.quotes_approve`, held by a person who neither wrote the revision nor
 * owns its deal, for an approval or a return), and verifies the state, the
 * hash, the approval policy and the expiry in one transaction.
 *
 * 201 with the revision, its decision panel and the decision; 200 for the
 * same command again; 409 `CRM_QUOTE_COMMAND_REUSED` for the id with anything
 * changed, `CRM_QUOTE_HASH_CHANGED` when the revision is not the one read,
 * `CRM_QUOTE_EXPIRED` once its last valid day has passed (the revision is
 * stamped expired).
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, revisionId: string }>('crm.view', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmQuoteDecisionBody);
        const commandId = body.commandId ?? req.headers.get('idempotency-key') ?? undefined;
        if (!commandId) {
            throw badRequest('Send a command id with the decision, in the body or the Idempotency-Key header.', {
                reason: 'CRM_COMMAND_ID_REQUIRED',
            });
        }
        const result = await decideCrmQuoteRevision(ctx, params.revisionId, { ...body, commandId });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
