import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { handBackErpStock } from '@/app-layer/usecases/erp/stock-activations';
import { ErpStockHandBackBody } from '@/app-layer/schemas/erp/stock.schemas';

/** Give a warehouse's stock back to another system (P25.2a). */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; warehouseId: string }>('erp_inventory.approve', async (req: NextRequest, { params }, ctx) => {
        const { warehouseId } = await params;
        const body = ErpStockHandBackBody.parse(await req.json());
        return jsonResponse(await handBackErpStock(ctx, warehouseId, body), { status: 201 });
    }),
);
