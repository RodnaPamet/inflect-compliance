import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpPaymentReleaseBody } from '@/app-layer/schemas/erp/payment-dispatch.schemas';
import { releaseErpPaymentBatch } from '@/app-layer/usecases/erp/payment-dispatch';

type Params = { tenantSlug: string; batchId: string };

/**
 * Release an approved batch, once: as a TEST bank file or through the
 * synthetic provider. Never by somebody who prepared it. Asked again, it
 * returns the batch and sends nothing.
 */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { batchId } = await params;
        return jsonResponse(await releaseErpPaymentBatch(ctx, batchId, ErpPaymentReleaseBody.parse(await req.json())));
    }),
);
