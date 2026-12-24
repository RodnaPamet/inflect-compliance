import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { refreshErpCloseRun } from '@/app-layer/usecases/erp/close/runs';

type Params = { tenantSlug: string; bookId: string; runId: string };

/** Read every source again and mark the signed lines that moved (P18.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (_req: NextRequest, { params }, ctx) => {
        const { bookId, runId } = await params;
        return jsonResponse(await refreshErpCloseRun(ctx, bookId, runId));
    }),
);
