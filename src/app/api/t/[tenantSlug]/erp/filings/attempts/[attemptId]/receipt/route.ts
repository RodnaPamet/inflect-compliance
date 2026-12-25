import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { recordErpFilingReceipt } from '@/app-layer/usecases/erp/filing/attempt-outcomes';
import { ErpFilingAttemptReceiptBody } from '@/app-layer/schemas/erp/filing-packets.schemas';

type Params = { tenantSlug: string; attemptId: string };

/** Record the incoming number. It is not an acceptance (P19). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.filings_manage', async (req: NextRequest, { params }, ctx) => {
        const { attemptId } = await params;
        const input = ErpFilingAttemptReceiptBody.parse(await req.json());
        return jsonResponse(await recordErpFilingReceipt(ctx, attemptId, input));
    }),
);
