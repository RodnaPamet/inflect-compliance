import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { lockErpCloseRun } from '@/app-layer/usecases/erp/close/lock';
import { ErpCloseVersionBody } from '@/app-layer/schemas/erp/close.schemas';

type Params = { tenantSlug: string; bookId: string; runId: string };

/** Lock a frozen month: another person than the one who froze it (P18.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { bookId, runId } = await params;
        const input = ErpCloseVersionBody.parse(await req.json());
        return jsonResponse(await lockErpCloseRun(ctx, bookId, runId, input));
    }),
);
