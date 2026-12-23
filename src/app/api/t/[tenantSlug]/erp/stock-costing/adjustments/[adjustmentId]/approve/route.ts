import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { approveErpCostAdjustment } from '@/app-layer/usecases/erp/costing/adjustments';
import { ErpCostDecisionBody } from '@/app-layer/schemas/erp/costing.schemas';

type Params = { tenantSlug: string; adjustmentId: string };

/** Approve it; its entries are made in the same step (P26.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { adjustmentId } = await params;
        const body = ErpCostDecisionBody.parse(await req.json());
        return jsonResponse(await approveErpCostAdjustment(ctx, adjustmentId, body));
    }),
);
