import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { badRequest } from '@/lib/errors/types';
import { confirmCrmSalesOrder } from '@/app-layer/usecases/crm/orders';
import { CrmSalesOrderConfirmBody } from '@/app-layer/schemas/crm/order.schemas';

/**
 * Record the customer's confirmation of a draft order: how and when they
 * confirmed (P10.1). The deal's owner or a sales manager. 201 with the order
 * and the step; 200 for the same command again; 409 `CRM_STALE_VERSION` with
 * the latest order.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, orderId: string }>('crm.deals_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmSalesOrderConfirmBody);
        const commandId = body.commandId ?? req.headers.get('idempotency-key') ?? undefined;
        if (!commandId) {
            throw badRequest('Send a command id with the step, in the body or the Idempotency-Key header.', {
                reason: 'CRM_COMMAND_ID_REQUIRED',
            });
        }
        const result = await confirmCrmSalesOrder(ctx, params.orderId, { ...body, commandId });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
