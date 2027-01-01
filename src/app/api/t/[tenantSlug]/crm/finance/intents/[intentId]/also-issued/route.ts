import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { badRequest } from '@/lib/errors/types';
import { settleCrmInvoiceErpNotice } from '@/app-layer/usecases/crm/invoice-erp-notices';
import { CrmInvoiceErpSettleBody } from '@/app-layer/schemas/crm/invoice-intent.schemas';

/**
 * Settle an invoice ERP issued for an entry that could not take it: until then
 * nothing else can issue one. 201 with the entry and the ERP invoice; 200 for
 * the same command again; 409 `CRM_STALE_VERSION` with the latest entry.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, intentId: string }>('crm.finance_review', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmInvoiceErpSettleBody);
        const commandId = body.commandId ?? req.headers.get('idempotency-key') ?? undefined;
        if (!commandId) {
            throw badRequest('Send a command id with the decision, in the body or the Idempotency-Key header.', {
                reason: 'CRM_COMMAND_ID_REQUIRED',
            });
        }
        const result = await settleCrmInvoiceErpNotice(ctx, params.intentId, { ...body, commandId });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
