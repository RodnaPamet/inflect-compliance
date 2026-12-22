import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { confirmErpSalesOrder } from '@/app-layer/usecases/erp/sales-orders';
import { ErpSalesOrderConfirmBody } from '@/app-layer/schemas/erp/sales-order.schemas';

type Params = { tenantSlug: string; orderId: string };

/** Confirm a draft, at the version that was read (P25.3a). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { orderId } = await params;
        const body = ErpSalesOrderConfirmBody.parse(await req.json());
        return jsonResponse(await confirmErpSalesOrder(ctx, orderId, body));
    }),
);
