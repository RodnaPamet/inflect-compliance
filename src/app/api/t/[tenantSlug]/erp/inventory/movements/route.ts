import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpStockMovements } from '@/app-layer/usecases/erp/stock-reads';
import { ErpStockMovementListQuery } from '@/app-layer/schemas/erp/stock.schemas';

/** The stock journal's movements, newest first (P25.2a). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.view', async (req: NextRequest, _routeArgs, ctx) => {
        const { limit, ...query } = ErpStockMovementListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listErpStockMovements(ctx, { ...query, pageSize: limit }));
    }),
);
