import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { rejectErpCostAdjustment } from '@/app-layer/usecases/erp/costing/adjustments';
import { ErpCostCloseBody } from '@/app-layer/schemas/erp/costing.schemas';

type Params = { tenantSlug: string; adjustmentId: string };

/** Close it unused (P26.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { adjustmentId } = await params;
        const body = ErpCostCloseBody.parse(await req.json());
        return jsonResponse(await rejectErpCostAdjustment(ctx, adjustmentId, body));
    }),
);
