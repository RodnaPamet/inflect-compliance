import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpStockConservation } from '@/app-layer/usecases/erp/stock-recovery';
import { ErpStockConservationQuery } from '@/app-layer/schemas/erp/stock-transfer.schemas';

/** Per item, whether every unit is in a warehouse or on its way (P25.2b). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.view', async (req: NextRequest, _routeArgs, ctx) => {
        const { limit, ...query } = ErpStockConservationQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await getErpStockConservation(ctx, { ...query, pageSize: limit }));
    }),
);
