import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpStockTransfer } from '@/app-layer/usecases/erp/stock-transfers';

/** One transfer: where every unit of it is (P25.2b). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; transferId: string }>('erp_inventory.view', async (_req: NextRequest, { params }, ctx) => {
        const { transferId } = await params;
        return jsonResponse(await getErpStockTransfer(ctx, transferId));
    }),
);
