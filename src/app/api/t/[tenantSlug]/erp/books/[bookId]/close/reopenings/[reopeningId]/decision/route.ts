import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { decideErpPeriodReopening } from '@/app-layer/usecases/erp/close/reopenings';
import { ErpCloseDecisionBody } from '@/app-layer/schemas/erp/close.schemas';

type Params = { tenantSlug: string; bookId: string; reopeningId: string };

/** Approve or refuse a request to reopen a month (P18.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { bookId, reopeningId } = await params;
        const input = ErpCloseDecisionBody.parse(await req.json());
        return jsonResponse(await decideErpPeriodReopening(ctx, bookId, reopeningId, input));
    }),
);
