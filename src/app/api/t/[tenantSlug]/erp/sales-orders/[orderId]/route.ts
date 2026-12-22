import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpSalesOrderUpdateBody } from '@/app-layer/schemas/erp/sales-order.schemas';
import { getErpSalesOrder, updateErpSalesOrder } from '@/app-layer/usecases/erp/sales-orders';

type Params = { tenantSlug: string; orderId: string };

/** A sales order with its lines, its stock movements and what became of each dispatch (P25.3a). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_inventory.view', async (_req: NextRequest, { params }, ctx) => {
        const { orderId } = await params;
        return jsonResponse(await getErpSalesOrder(ctx, orderId));
    }),
);

/** Write a draft again, whole, as its next revision (P25.3d2). */
export const PUT = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { orderId } = await params;
        const body = ErpSalesOrderUpdateBody.parse(await req.json());
        return jsonResponse(await updateErpSalesOrder(ctx, orderId, body));
    }),
);
