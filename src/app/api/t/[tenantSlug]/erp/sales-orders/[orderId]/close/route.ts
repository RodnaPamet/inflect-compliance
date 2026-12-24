import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { closeErpSalesOrder } from '@/app-layer/usecases/erp/sales-orders';
import { ErpSalesOrderCloseBody } from '@/app-layer/schemas/erp/sales-order.schemas';

type Params = { tenantSlug: string; orderId: string };

/** Close an order whose remainder is not wanted; what was sent may still come back (P25.3e). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_inventory.sales', async (req: NextRequest, { params }, ctx) => {
        const { orderId } = await params;
        const body = ErpSalesOrderCloseBody.parse(await req.json());
        return jsonResponse(await closeErpSalesOrder(ctx, orderId, body));
    }),
);
