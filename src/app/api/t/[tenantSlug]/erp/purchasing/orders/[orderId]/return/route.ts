import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { returnErpPurchaseOrder } from '@/app-layer/usecases/erp/purchase-orders';
import { ErpPurchaseOrderReturnBody } from '@/app-layer/schemas/erp/purchase-order.schemas';

type Params = { tenantSlug: string; orderId: string };

/** Send a submitted order back to draft, with a reason from the list (P25.1b). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_inventory.approve', async (req: NextRequest, { params }, ctx) => {
        const { orderId } = await params;
        const body = ErpPurchaseOrderReturnBody.parse(await req.json());
        return jsonResponse(await returnErpPurchaseOrder(ctx, orderId, body));
    }),
);
