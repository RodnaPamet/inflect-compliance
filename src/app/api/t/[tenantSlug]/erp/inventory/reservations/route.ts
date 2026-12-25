import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpStockReservations } from '@/app-layer/usecases/erp/stock-reads';
import { reserveErpStock } from '@/app-layer/usecases/erp/stock-movements';
import { ErpStockReservationListQuery, ErpStockReserveBody } from '@/app-layer/schemas/erp/stock.schemas';

/** Stock held: what is still open, and holding more (P25.2a). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.view', async (req: NextRequest, _routeArgs, ctx) => {
        const { limit, ...query } = ErpStockReservationListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listErpStockReservations(ctx, { ...query, pageSize: limit }));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.warehouse', async (req: NextRequest, _routeArgs, ctx) => {
        const body = ErpStockReserveBody.parse(await req.json());
        const answer = await reserveErpStock(ctx, body);
        return jsonResponse(answer, { status: answer.replayed ? 200 : 201 });
    }),
);
