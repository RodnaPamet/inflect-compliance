import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpPaymentBatchEditBody } from '@/app-layer/schemas/erp/payment-batches.schemas';
import { editErpPaymentBatch } from '@/app-layer/usecases/erp/payment-batches';

type Params = { tenantSlug: string; batchId: string };

/** Replace what a batch pays. It is a new revision, and no earlier approval counts. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { batchId } = await params;
        return jsonResponse(await editErpPaymentBatch(ctx, batchId, ErpPaymentBatchEditBody.parse(await req.json())));
    }),
);
