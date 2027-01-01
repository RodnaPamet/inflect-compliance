import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { recordErpParallelCheck } from '@/app-layer/usecases/erp/cutover/parallel-checks';
import { ErpParallelCheckBody } from '@/app-layer/schemas/erp/parallel.schemas';

type Params = { tenantSlug: string; runId: string };

/** Compare one area with the former system's figures (P27.2). A payroll or bank area asks its own restricted key in the usecase. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { runId } = await params;
        const result = await recordErpParallelCheck(ctx, runId, ErpParallelCheckBody.parse(await req.json()));
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
