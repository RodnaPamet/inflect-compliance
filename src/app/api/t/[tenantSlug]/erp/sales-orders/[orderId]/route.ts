import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpSalesOrder } from '@/app-layer/usecases/erp/sales-orders';

type Params = { tenantSlug: string; orderId: string };

/** A sales order with its lines, its stock movements and what became of each dispatch (P25.3a). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_inventory.view', async (_req: NextRequest, { params }, ctx) => {
        const { orderId } = await params;
        return jsonResponse(await getErpSalesOrder(ctx, orderId));
    }),
);
