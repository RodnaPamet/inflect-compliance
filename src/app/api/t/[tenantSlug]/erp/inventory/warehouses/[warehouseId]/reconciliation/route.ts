import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { reconcileWarehouse } from '@/app-layer/usecases/erp/stock-reads';

/** Whether a warehouse's balances are the sum of its journal (P25.2a). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; warehouseId: string }>('erp_inventory.view', async (_req: NextRequest, { params }, ctx) => {
        const { warehouseId } = await params;
        return jsonResponse(await reconcileWarehouse(ctx, warehouseId));
    }),
);
