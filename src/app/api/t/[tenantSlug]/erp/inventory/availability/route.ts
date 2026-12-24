import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpStockAvailability } from '@/app-layer/usecases/erp/stock-reads';
import { ErpStockAvailabilityQuery } from '@/app-layer/schemas/erp/stock.schemas';

/** One item's stock per warehouse, each figure with its source and time (P25.2a). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.view', async (req: NextRequest, _routeArgs, ctx) => {
        const query = ErpStockAvailabilityQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await getErpStockAvailability(ctx, query));
    }),
);
