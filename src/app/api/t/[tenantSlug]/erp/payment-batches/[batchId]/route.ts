import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { readErpPaymentBatch } from '@/app-layer/usecases/erp/payment-batches';

type Params = { tenantSlug: string; batchId: string };

/** One payment batch: its payments, approvals and what the reader may do. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (_req: NextRequest, { params }, ctx) => {
        const { batchId } = await params;
        return jsonResponse(await readErpPaymentBatch(ctx, batchId));
    }),
);
