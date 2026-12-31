import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpPaymentBatchDecisionBody } from '@/app-layer/schemas/erp/payment-batches.schemas';
import { decideErpPaymentBatch } from '@/app-layer/usecases/erp/payment-approvals';

type Params = { tenantSlug: string; batchId: string };

/** Approve exactly what was read, or send it back. Never by somebody who prepared it. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { batchId } = await params;
        return jsonResponse(await decideErpPaymentBatch(ctx, batchId, ErpPaymentBatchDecisionBody.parse(await req.json())));
    }),
);
