import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { withdrawErpFilingReceipt } from '@/app-layer/usecases/erp/filing/attempt-outcomes';
import { ErpFilingAttemptReceiptWithdrawalBody } from '@/app-layer/schemas/erp/filing-packets.schemas';

type Params = { tenantSlug: string; attemptId: string };

/** Take back an incoming number recorded by mistake, on evidence of the mistake (P19). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.filings_manage', async (req: NextRequest, { params }, ctx) => {
        const { attemptId } = await params;
        const input = ErpFilingAttemptReceiptWithdrawalBody.parse(await req.json());
        return jsonResponse(await withdrawErpFilingReceipt(ctx, attemptId, input));
    }),
);
