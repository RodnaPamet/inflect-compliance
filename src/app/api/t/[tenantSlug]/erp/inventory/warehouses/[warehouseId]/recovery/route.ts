import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpWarehouseRecovery } from '@/app-layer/usecases/erp/stock-recovery';

/** What somebody putting a warehouse right needs to read (P25.2b). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; warehouseId: string }>('erp_inventory.view', async (_req: NextRequest, { params }, ctx) => {
        const { warehouseId } = await params;
        return jsonResponse(await getErpWarehouseRecovery(ctx, warehouseId));
    }),
);
