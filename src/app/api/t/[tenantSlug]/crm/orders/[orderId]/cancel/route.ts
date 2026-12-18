import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { badRequest } from '@/lib/errors/types';
import { cancelCrmSalesOrder } from '@/app-layer/usecases/crm/orders';
import { CrmSalesOrderCancelBody } from '@/app-layer/schemas/crm/order.schemas';

/**
 * Cancel a draft or confirmed order with a closed reason (P10.1), never once
 * finance has its revision (409 `CRM_ORDER_INVOICE_INTENT_EXISTS`). The
 * deal's owner or a sales manager. 201 with the order and the step; 200 for
 * the same command again; 409 `CRM_STALE_VERSION` with the latest order.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, orderId: string }>('crm.deals_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmSalesOrderCancelBody);
        const commandId = body.commandId ?? req.headers.get('idempotency-key') ?? undefined;
        if (!commandId) {
            throw badRequest('Send a command id with the step, in the body or the Idempotency-Key header.', {
                reason: 'CRM_COMMAND_ID_REQUIRED',
            });
        }
        const result = await cancelCrmSalesOrder(ctx, params.orderId, { ...body, commandId });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
