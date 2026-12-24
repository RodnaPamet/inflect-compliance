import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { explainErpParallelVariance } from '@/app-layer/usecases/erp/cutover/parallel-checks';
import { ErpParallelExplainBody } from '@/app-layer/schemas/erp/parallel.schemas';

type Params = { tenantSlug: string; runId: string; varianceId: string };

/** Say why a difference of this trial month is there (P27.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { runId, varianceId } = await params;
        return jsonResponse(await explainErpParallelVariance(ctx, varianceId, { ...ErpParallelExplainBody.parse(await req.json()), runId }));
    }),
);
