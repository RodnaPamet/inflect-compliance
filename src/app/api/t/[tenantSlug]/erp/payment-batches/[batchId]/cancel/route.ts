import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpPaymentBatchCancelBody } from '@/app-layer/schemas/erp/payment-batches.schemas';
import { cancelErpPaymentBatch } from '@/app-layer/usecases/erp/payment-batches';

type Params = { tenantSlug: string; batchId: string };

/** Give a batch up before it leaves. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { batchId } = await params;
        return jsonResponse(await cancelErpPaymentBatch(ctx, batchId, ErpPaymentBatchCancelBody.parse(await req.json())));
    }),
);
