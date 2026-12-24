import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { decideStockActivation } from '@/app-layer/usecases/erp/stock-activations';
import { ErpStockActivationDecisionBody } from '@/app-layer/schemas/erp/stock.schemas';

/** A second person approves or rejects an activation (P25.2a). */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; activationId: string }>('erp_inventory.approve', async (req: NextRequest, { params }, ctx) => {
        const { activationId } = await params;
        const body = ErpStockActivationDecisionBody.parse(await req.json());
        return jsonResponse(await decideStockActivation(ctx, activationId, body));
    }),
);
