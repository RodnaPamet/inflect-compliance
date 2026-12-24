import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { badRequest } from '@/lib/errors/types';
import { listCrmLostBookInvoices, recoverCrmLostBookInvoice } from '@/app-layer/usecases/crm/invoice-recovery';
import { CrmInvoiceRecoveryBody } from '@/app-layer/schemas/crm/invoice-intent.schemas';

/**
 * While CRM is held after a database restore: the invoices the accounting
 * books hold for issue attempts the restored database lost, each with the
 * finance entries its figures match. Empty, and no book read, otherwise.
 */
export const GET = withApiErrorHandling(
    requirePermission('crm.finance_review', async (_req, _routeArgs, ctx) => jsonResponse(await listCrmLostBookInvoices(ctx))),
);

/**
 * Record such an attempt again on the entry finance names, from what the book
 * shows now; nothing is sent. 201 with the attempt and its invoice link; 200
 * for the same command again.
 */
export const POST = withApiErrorHandling(
    requirePermission('crm.finance_review', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmInvoiceRecoveryBody);
        const commandId = body.commandId ?? req.headers.get('idempotency-key') ?? undefined;
        if (!commandId) {
            throw badRequest('Send a command id with the request, in the body or the Idempotency-Key header.', {
                reason: 'CRM_COMMAND_ID_REQUIRED',
            });
        }
        const result = await recoverCrmLostBookInvoice(ctx, { ...body, commandId });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
