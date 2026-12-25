import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getStockActivation } from '@/app-layer/usecases/erp/stock-activations';

/** One activation with its counted lines (P25.2a). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; activationId: string }>('erp_inventory.view', async (_req: NextRequest, { params }, ctx) => {
        const { activationId } = await params;
        return jsonResponse(await getStockActivation(ctx, activationId));
    }),
);
