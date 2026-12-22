import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { createErpSalesOrder, listErpSalesOrders } from '@/app-layer/usecases/erp/sales-orders';
import { ErpSalesOrderCreateBody, ErpSalesOrderListQuery } from '@/app-layer/schemas/erp/sales-order.schemas';

/**
 * ERP's own sales orders, newest first, and a new draft (Inflect Business
 * P25.3a). The same command id again answers with the order it wrote (200).
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.view', async (req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listErpSalesOrders(ctx, ErpSalesOrderListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_accounting.accounting_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = ErpSalesOrderCreateBody.parse(await req.json());
        const result = await createErpSalesOrder(ctx, body);
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
