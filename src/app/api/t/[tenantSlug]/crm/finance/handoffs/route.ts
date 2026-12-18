import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { badRequest } from '@/lib/errors/types';
import { commitCrmInvoiceHandoff, listCrmInvoiceHandoffs } from '@/app-layer/usecases/crm/invoice-handoffs';
import { CrmInvoiceHandoffCommitBody, CrmInvoiceHandoffListQuery } from '@/app-layer/schemas/crm/invoice-intent.schemas';

/** The workspace's handoffs to external books (P07.1), newest first: finance reviewers only. */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.finance_review', async (req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listCrmInvoiceHandoffs(ctx, CrmInvoiceHandoffListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);

/**
 * Hand 1 to 100 queued entries off to the manual route as one numbered batch,
 * one instruction per accepted revision, exactly as the preview named by
 * `expectedContentHash` showed it. 201 with the batch and every row; 200 for
 * the same command again; 409 `CRM_INVOICE_HANDOFF_PREVIEW_CHANGED`, with the
 * handoff as it would be now, when the queue moved since that preview; 409
 * `CRM_INVOICE_HANDOFF_EMPTY` when the selection includes nothing. Nothing is
 * invoiced or sent.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.finance_review', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmInvoiceHandoffCommitBody);
        const commandId = body.commandId ?? req.headers.get('idempotency-key') ?? undefined;
        if (!commandId) {
            throw badRequest('Send a command id with the handoff, in the body or the Idempotency-Key header.', {
                reason: 'CRM_COMMAND_ID_REQUIRED',
            });
        }
        const result = await commitCrmInvoiceHandoff(ctx, { intentIds: body.intentIds, commandId, expectedContentHash: body.expectedContentHash });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
