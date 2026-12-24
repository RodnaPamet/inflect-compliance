import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpParallelRun } from '@/app-layer/usecases/erp/cutover/parallel-runs';

type Params = { tenantSlug: string; runId: string };

/** One trial month: what it compares, what was found and what is still missing (P27.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => jsonResponse(await getErpParallelRun(ctx, (await params).runId))),
);
