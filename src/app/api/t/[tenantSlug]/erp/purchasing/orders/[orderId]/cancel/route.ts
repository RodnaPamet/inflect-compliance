import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { cancelErpPurchaseOrder } from '@/app-layer/usecases/erp/purchase-orders';
import { ErpPurchaseOrderCancelBody } from '@/app-layer/schemas/erp/purchase-order.schemas';

type Params = { tenantSlug: string; orderId: string };

/** Cancel an order nothing has arrived on, with a reason from the list (P25.1b). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_inventory.purchasing', async (req: NextRequest, { params }, ctx) => {
        const { orderId } = await params;
        const body = ErpPurchaseOrderCancelBody.parse(await req.json());
        return jsonResponse(await cancelErpPurchaseOrder(ctx, orderId, body));
    }),
);
