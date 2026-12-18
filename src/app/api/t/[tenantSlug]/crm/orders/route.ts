import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { createCrmSalesOrder, listCrmSalesOrders } from '@/app-layer/usecases/crm/orders';
import { CrmSalesOrderCreateBody, CrmSalesOrderListQuery } from '@/app-layer/schemas/crm/order.schemas';

/**
 * The sales orders the caller may see (an order is seen where its deal is),
 * newest first (P10.1).
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.view', async (req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listCrmSalesOrders(ctx, CrmSalesOrderListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);

/**
 * Open a sales order for an accepted revision the caller may work. 201
 * `CREATED`; 200 `EXISTING` (the revision's open order, whoever opened it)
 * or a replay of the same `Idempotency-Key` (or `createKey`) and input; 200
 * `REFUSED` with a code. Another input under a used key is 409.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.deals_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmSalesOrderCreateBody);
        const createKey = body.createKey ?? req.headers.get('idempotency-key') ?? undefined;
        const result = await createCrmSalesOrder(ctx, { ...body, createKey });
        return jsonResponse(result, { status: result.outcome === 'CREATED' && !result.replayed ? 201 : 200 });
    }),
);
