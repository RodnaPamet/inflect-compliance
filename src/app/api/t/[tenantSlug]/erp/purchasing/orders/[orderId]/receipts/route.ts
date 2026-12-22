import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { receiveErpPurchaseOrder } from '@/app-layer/usecases/erp/purchase-receipts';
import { ErpPurchaseReceiptBody } from '@/app-layer/schemas/erp/purchase-order.schemas';

type Params = { tenantSlug: string; orderId: string };

/** Put a delivery on hand against its purchase order (P25.2a2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_inventory.warehouse', async (req: NextRequest, { params }, ctx) => {
        const { orderId } = await params;
        const body = ErpPurchaseReceiptBody.parse(await req.json());
        const answer = await receiveErpPurchaseOrder(ctx, orderId, body);
        return jsonResponse(answer, { status: answer.replayed ? 200 : 201 });
    }),
);
