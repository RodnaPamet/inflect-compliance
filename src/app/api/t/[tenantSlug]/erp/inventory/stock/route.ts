import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpStockOverview } from '@/app-layer/usecases/erp/stock-overview';
import { ErpStockOverviewQuery } from '@/app-layer/schemas/erp/stock.schemas';

/** The stock list: a page of items with their figures per warehouse (P25.2c). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.view', async (req: NextRequest, _routeArgs, ctx) => {
        const { limit, ...query } = ErpStockOverviewQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listErpStockOverview(ctx, { ...query, pageSize: limit }));
    }),
);
