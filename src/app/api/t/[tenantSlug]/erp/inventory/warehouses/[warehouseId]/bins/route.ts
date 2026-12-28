import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { addErpBin } from '@/app-layer/usecases/erp/warehouses';
import { ErpBinCreateBody } from '@/app-layer/schemas/erp/inventory.schemas';

/** Add a bin to a warehouse (P25.1a). */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; warehouseId: string }>('erp_inventory.manage', async (req: NextRequest, { params }, ctx) => {
        const { warehouseId } = await params;
        const body = ErpBinCreateBody.parse(await req.json());
        return jsonResponse(await addErpBin(ctx, warehouseId, body), { status: 201 });
    }),
);
