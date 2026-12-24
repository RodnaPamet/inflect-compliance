import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpStockItems } from '@/app-layer/usecases/erp/stock-items';
import { ErpStockItemListQuery } from '@/app-layer/schemas/erp/inventory.schemas';

/** The goods ERP keeps in stock, with how each is counted and tracked (P25.1a). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.view', async (req: NextRequest, _routeArgs, ctx) => {
        const { limit, ...query } = ErpStockItemListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listErpStockItems(ctx, { ...query, pageSize: limit }));
    }),
);
