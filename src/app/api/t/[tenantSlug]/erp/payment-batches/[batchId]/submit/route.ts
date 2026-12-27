import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpPaymentBatchSubmitBody } from '@/app-layer/schemas/erp/payment-batches.schemas';
import { submitErpPaymentBatch } from '@/app-layer/usecases/erp/payment-approvals';

type Params = { tenantSlug: string; batchId: string };

/** Ask for a batch to be approved, by one person or anybody who may. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { batchId } = await params;
        return jsonResponse(await submitErpPaymentBatch(ctx, batchId, ErpPaymentBatchSubmitBody.parse(await req.json())));
    }),
);
