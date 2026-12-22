import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpStockItem } from '@/app-layer/usecases/erp/stock-items';

/** One item as stock: its tracking, its units and its barcodes (P25.1a). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; itemId: string }>('erp_inventory.view', async (_req: NextRequest, { params }, ctx) => {
        const { itemId } = await params;
        return jsonResponse(await getErpStockItem(ctx, itemId));
    }),
);
