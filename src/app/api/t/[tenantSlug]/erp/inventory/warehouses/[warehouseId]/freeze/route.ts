import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { freezeErpWarehouse } from '@/app-layer/usecases/erp/warehouse-freeze';
import { ErpWarehouseFreezeBody } from '@/app-layer/schemas/erp/stock-transfer.schemas';

/** Stop every movement of a warehouse, corrections apart (P25.2b). */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; warehouseId: string }>('erp_inventory.manage', async (req: NextRequest, { params }, ctx) => {
        const { warehouseId } = await params;
        const body = ErpWarehouseFreezeBody.parse(await req.json());
        return jsonResponse(await freezeErpWarehouse(ctx, warehouseId, body));
    }),
);
