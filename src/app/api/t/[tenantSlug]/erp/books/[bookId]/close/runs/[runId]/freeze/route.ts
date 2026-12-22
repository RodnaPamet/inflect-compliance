import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { freezeErpCloseRun } from '@/app-layer/usecases/erp/close/lock';
import { ErpCloseVersionBody } from '@/app-layer/schemas/erp/close.schemas';

type Params = { tenantSlug: string; bookId: string; runId: string };

/** Freeze the month's figures as provisional; posting goes on (P18.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId, runId } = await params;
        const input = ErpCloseVersionBody.parse(await req.json());
        return jsonResponse(await freezeErpCloseRun(ctx, bookId, runId, input));
    }),
);
