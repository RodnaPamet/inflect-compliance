import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { createErpPurchaseOrder } from '@/app-layer/usecases/erp/purchase-orders';
import { listErpPurchaseOrdersNamed } from '@/app-layer/usecases/erp/purchasing-screens';
import { ErpPurchaseOrderCreateBody, ErpPurchaseOrderListQuery } from '@/app-layer/schemas/erp/purchase-order.schemas';

/**
 * The workspace's purchase orders, newest first, and a new draft (Inflect
 * Business P25.1b). The same command id again answers with the order it
 * wrote (200).
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.view', async (req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listErpPurchaseOrdersNamed(ctx, ErpPurchaseOrderListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.purchasing', async (req: NextRequest, _routeArgs, ctx) => {
        const body = ErpPurchaseOrderCreateBody.parse(await req.json());
        const result = await createErpPurchaseOrder(ctx, body);
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
