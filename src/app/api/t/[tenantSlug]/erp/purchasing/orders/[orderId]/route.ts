import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpPurchaseOrder, updateErpPurchaseOrder } from '@/app-layer/usecases/erp/purchase-orders';
import { ErpPurchaseOrderUpdateBody } from '@/app-layer/schemas/erp/purchase-order.schemas';

type Params = { tenantSlug: string; orderId: string };

/** A purchase order with its lines, totals and what has arrived (P25.1b). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_inventory.view', async (_req: NextRequest, { params }, ctx) => {
        const { orderId } = await params;
        return jsonResponse(await getErpPurchaseOrder(ctx, orderId));
    }),
);

/** Rewrite a draft whole, at the version that was read (P25.1b). */
export const PUT = withApiErrorHandling(
    requirePermission<Params>('erp_inventory.purchasing', async (req: NextRequest, { params }, ctx) => {
        const { orderId } = await params;
        const body = ErpPurchaseOrderUpdateBody.parse(await req.json());
        return jsonResponse(await updateErpPurchaseOrder(ctx, orderId, body));
    }),
);
