import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { unfreezeErpWarehouse } from '@/app-layer/usecases/erp/warehouse-freeze';
import { ErpWarehouseUnfreezeBody } from '@/app-layer/schemas/erp/stock-transfer.schemas';

/** Lift a freeze: a second person, and a warehouse that reconciles (P25.2b). */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; warehouseId: string }>('erp_inventory.approve', async (req: NextRequest, { params }, ctx) => {
        const { warehouseId } = await params;
        const body = ErpWarehouseUnfreezeBody.parse(await req.json());
        return jsonResponse(await unfreezeErpWarehouse(ctx, warehouseId, body));
    }),
);
