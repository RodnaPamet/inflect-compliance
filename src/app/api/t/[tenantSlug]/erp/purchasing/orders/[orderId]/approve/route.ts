import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { approveErpPurchaseOrder } from '@/app-layer/usecases/erp/purchase-orders';
import { ErpPurchaseOrderApproveBody } from '@/app-layer/schemas/erp/purchase-order.schemas';

type Params = { tenantSlug: string; orderId: string };

/** A second person approves exactly the order they read, by its content hash (P25.1b). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_inventory.approve', async (req: NextRequest, { params }, ctx) => {
        const { orderId } = await params;
        const body = ErpPurchaseOrderApproveBody.parse(await req.json());
        return jsonResponse(await approveErpPurchaseOrder(ctx, orderId, body));
    }),
);
