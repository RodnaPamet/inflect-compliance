import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { abandonErpParallelRun } from '@/app-layer/usecases/erp/cutover/parallel-runs';
import { ErpParallelAbandonBody } from '@/app-layer/schemas/erp/parallel.schemas';

type Params = { tenantSlug: string; runId: string };

/** Give a trial month up; what was compared is kept (P27.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { runId } = await params;
        return jsonResponse(await abandonErpParallelRun(ctx, runId, ErpParallelAbandonBody.parse(await req.json())));
    }),
);
