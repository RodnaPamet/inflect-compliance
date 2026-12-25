import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpWarehouse, updateErpWarehouse } from '@/app-layer/usecases/erp/warehouses';
import { ErpWarehouseUpdateBody } from '@/app-layer/schemas/erp/inventory.schemas';

/** One warehouse with its bins and its stock-writer history; relabel or archive it (P25.1a). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; warehouseId: string }>('erp_inventory.view', async (_req: NextRequest, { params }, ctx) => {
        const { warehouseId } = await params;
        return jsonResponse(await getErpWarehouse(ctx, warehouseId));
    }),
);

export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; warehouseId: string }>('erp_inventory.manage', async (req: NextRequest, { params }, ctx) => {
        const { warehouseId } = await params;
        const body = ErpWarehouseUpdateBody.parse(await req.json());
        return jsonResponse(await updateErpWarehouse(ctx, warehouseId, body));
    }),
);
