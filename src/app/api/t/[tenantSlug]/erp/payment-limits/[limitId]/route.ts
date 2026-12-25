import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpPaymentLimit } from '@/app-layer/usecases/erp/payment-limits';

type Params = { tenantSlug: string; limitId: string };

/** One payment limit (P21). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (_req: NextRequest, { params }, ctx) => {
        const { limitId } = await params;
        return jsonResponse(await getErpPaymentLimit(ctx, limitId));
    }),
);
