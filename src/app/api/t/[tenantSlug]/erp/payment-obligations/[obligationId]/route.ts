import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpPaymentObligation } from '@/app-layer/usecases/erp/payment-obligations';

type Params = { tenantSlug: string; obligationId: string };

/** One amount to pay (P21). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (_req: NextRequest, { params }, ctx) => {
        const { obligationId } = await params;
        return jsonResponse(await getErpPaymentObligation(ctx, obligationId));
    }),
);
