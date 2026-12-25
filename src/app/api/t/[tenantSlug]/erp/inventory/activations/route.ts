import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listStockActivations, prepareStockActivation } from '@/app-layer/usecases/erp/stock-activations';
import { ErpStockActivationBody, ErpStockDecisionListQuery } from '@/app-layer/schemas/erp/stock.schemas';

/** ERP taking over warehouses: the list, and preparing one (P25.2a). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.view', async (req: NextRequest, _routeArgs, ctx) => {
        const { limit, ...query } = ErpStockDecisionListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listStockActivations(ctx, { ...query, pageSize: limit }));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = ErpStockActivationBody.parse(await req.json());
        const answer = await prepareStockActivation(ctx, body);
        return jsonResponse(answer, { status: answer.replayed ? 200 : 201 });
    }),
);
