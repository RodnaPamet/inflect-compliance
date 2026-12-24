import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { signOffErpParallelRun } from '@/app-layer/usecases/erp/cutover/parallel-certificate';
import { ErpParallelVersionBody } from '@/app-layer/schemas/erp/parallel.schemas';

type Params = { tenantSlug: string; runId: string };

/** Sign a trial month off, as somebody who prepared none of it (P27.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { runId } = await params;
        return jsonResponse(await signOffErpParallelRun(ctx, runId, ErpParallelVersionBody.parse(await req.json())));
    }),
);
