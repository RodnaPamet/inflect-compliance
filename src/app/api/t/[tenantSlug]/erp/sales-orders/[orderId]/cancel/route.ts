import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { cancelErpSalesOrder } from '@/app-layer/usecases/erp/sales-orders';
import { ErpSalesOrderCancelBody } from '@/app-layer/schemas/erp/sales-order.schemas';

type Params = { tenantSlug: string; orderId: string };

/** Cancel an order nothing is out on, with a reason from the list (P25.3a). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { orderId } = await params;
        const body = ErpSalesOrderCancelBody.parse(await req.json());
        return jsonResponse(await cancelErpSalesOrder(ctx, orderId, body));
    }),
);
