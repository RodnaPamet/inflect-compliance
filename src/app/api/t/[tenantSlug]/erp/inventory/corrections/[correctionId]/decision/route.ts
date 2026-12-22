import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { decideStockCorrection } from '@/app-layer/usecases/erp/stock-corrections';
import { ErpStockCorrectionDecisionBody } from '@/app-layer/schemas/erp/stock.schemas';

/** A second person approves or rejects a correction (P25.2a). */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; correctionId: string }>('erp_inventory.approve', async (req: NextRequest, { params }, ctx) => {
        const { correctionId } = await params;
        const body = ErpStockCorrectionDecisionBody.parse(await req.json());
        return jsonResponse(await decideStockCorrection(ctx, correctionId, body));
    }),
);
