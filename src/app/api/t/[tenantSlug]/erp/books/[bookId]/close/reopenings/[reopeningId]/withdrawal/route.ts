import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { withdrawErpPeriodReopening } from '@/app-layer/usecases/erp/close/reopenings';
import { ErpCloseVersionBody } from '@/app-layer/schemas/erp/close.schemas';

type Params = { tenantSlug: string; bookId: string; reopeningId: string };

/** Withdraw one's own request to reopen (P18.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId, reopeningId } = await params;
        const input = ErpCloseVersionBody.parse(await req.json());
        return jsonResponse(await withdrawErpPeriodReopening(ctx, bookId, reopeningId, input));
    }),
);
