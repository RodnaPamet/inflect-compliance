import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpCostAdjustment } from '@/app-layer/usecases/erp/costing/reads';
import { ErpCostAdjustmentLinesQuery } from '@/app-layer/schemas/erp/costing.schemas';

type Params = { tenantSlug: string; adjustmentId: string };

/** One stated cost or change, with what each line is about (P26.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { adjustmentId } = await params;
        const query = ErpCostAdjustmentLinesQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getErpCostAdjustment(ctx, adjustmentId, query));
    }),
);
