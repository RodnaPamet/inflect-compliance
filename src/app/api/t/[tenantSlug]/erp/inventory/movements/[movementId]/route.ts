import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpStockMovement } from '@/app-layer/usecases/erp/stock-reads';

/** One movement with its lines (P25.2a). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; movementId: string }>('erp_inventory.view', async (_req: NextRequest, { params }, ctx) => {
        const { movementId } = await params;
        return jsonResponse(await getErpStockMovement(ctx, movementId));
    }),
);
