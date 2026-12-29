import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { releaseErpSalesOrder } from '@/app-layer/usecases/erp/sales-order-stock';
import { ErpSalesOrderReleaseBody } from '@/app-layer/schemas/erp/sales-order.schemas';

type Params = { tenantSlug: string; orderId: string };

/** Let go of stock an order holds (P25.3a). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_inventory.warehouse', async (req: NextRequest, { params }, ctx) => {
        const { orderId } = await params;
        const body = ErpSalesOrderReleaseBody.parse(await req.json());
        const answer = await releaseErpSalesOrder(ctx, orderId, body);
        return jsonResponse(answer, { status: answer.replayed ? 200 : 201 });
    }),
);
