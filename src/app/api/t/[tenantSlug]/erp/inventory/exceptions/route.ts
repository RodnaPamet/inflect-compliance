import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listStockExceptions, reportMissingStock } from '@/app-layer/usecases/erp/stock-exceptions';
import { ErpStockExceptionBody, ErpStockExceptionListQuery } from '@/app-layer/schemas/erp/stock-transfer.schemas';

/** Units reported missing: the list, and reporting some (P25.2b). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.view', async (req: NextRequest, _routeArgs, ctx) => {
        const { limit, ...query } = ErpStockExceptionListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listStockExceptions(ctx, { ...query, pageSize: limit }));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.warehouse', async (req: NextRequest, _routeArgs, ctx) => {
        const body = ErpStockExceptionBody.parse(await req.json());
        const answer = await reportMissingStock(ctx, body);
        return jsonResponse(answer, { status: answer.replayed ? 200 : 201 });
    }),
);
