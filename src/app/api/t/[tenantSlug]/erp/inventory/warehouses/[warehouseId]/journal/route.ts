import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpWarehouseJournal } from '@/app-layer/usecases/erp/stock-reads';
import { ErpWarehouseJournalQuery } from '@/app-layer/schemas/erp/stock.schemas';

/** A warehouse's journal, line by line (P25.2a). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; warehouseId: string }>('erp_inventory.view', async (req: NextRequest, { params }, ctx) => {
        const { warehouseId } = await params;
        const { limit, ...query } = ErpWarehouseJournalQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await getErpWarehouseJournal(ctx, warehouseId, { ...query, pageSize: limit }));
    }),
);
