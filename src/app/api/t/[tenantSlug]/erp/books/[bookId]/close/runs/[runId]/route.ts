import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpCloseRun } from '@/app-layer/usecases/erp/close/runs';

type Params = { tenantSlug: string; bookId: string; runId: string };

/** One close with its checklist and what each source says now (P18.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { bookId, runId } = await params;
        return jsonResponse(await getErpCloseRun(ctx, bookId, runId));
    }),
);
