import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { dispatchErpSalesOrder } from '@/app-layer/usecases/erp/sales-order-stock';
import { ErpSalesOrderDispatchBody } from '@/app-layer/schemas/erp/sales-order.schemas';

type Params = { tenantSlug: string; orderId: string };

/** Send out stock an order holds (P25.3a). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_inventory.warehouse', async (req: NextRequest, { params }, ctx) => {
        const { orderId } = await params;
        const body = ErpSalesOrderDispatchBody.parse(await req.json());
        const answer = await dispatchErpSalesOrder(ctx, orderId, body);
        return jsonResponse(answer, { status: answer.replayed ? 200 : 201 });
    }),
);
