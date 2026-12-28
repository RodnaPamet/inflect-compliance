import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpStockBalances } from '@/app-layer/usecases/erp/stock-reads';
import { ErpStockBalanceListQuery } from '@/app-layer/schemas/erp/stock.schemas';

/** Where stock lies, for the warehouses ERP keeps (P25.2a). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.view', async (req: NextRequest, _routeArgs, ctx) => {
        const { limit, ...query } = ErpStockBalanceListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listErpStockBalances(ctx, { ...query, pageSize: limit }));
    }),
);
