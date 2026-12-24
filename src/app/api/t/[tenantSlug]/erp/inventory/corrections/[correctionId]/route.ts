import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getStockCorrection } from '@/app-layer/usecases/erp/stock-corrections';

/** One correction with its lines (P25.2a). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; correctionId: string }>('erp_inventory.view', async (_req: NextRequest, { params }, ctx) => {
        const { correctionId } = await params;
        return jsonResponse(await getStockCorrection(ctx, correctionId));
    }),
);
