import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { prepareStockReversal } from '@/app-layer/usecases/erp/stock-corrections';
import { ErpStockReversalBody } from '@/app-layer/schemas/erp/stock.schemas';

/** Prepare the undoing of one movement; another person approves it (P25.2a). */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; movementId: string }>('erp_inventory.manage', async (req: NextRequest, { params }, ctx) => {
        const { movementId } = await params;
        const body = ErpStockReversalBody.parse(await req.json());
        const answer = await prepareStockReversal(ctx, { ...body, movementId });
        return jsonResponse(answer, { status: answer.replayed ? 200 : 201 });
    }),
);
