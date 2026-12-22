import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpPaymentRefreshBody } from '@/app-layer/schemas/erp/payment-dispatch.schemas';
import { refreshErpPaymentStatus } from '@/app-layer/usecases/erp/payment-dispatch';

type Params = { tenantSlug: string; batchId: string };

/** Ask the provider what became of a released batch. It sends no payment. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { batchId } = await params;
        ErpPaymentRefreshBody.parse(await req.json());
        return jsonResponse(await refreshErpPaymentStatus(ctx, batchId));
    }),
);
