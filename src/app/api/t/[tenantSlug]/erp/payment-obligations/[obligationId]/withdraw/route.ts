import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { withdrawErpPaymentObligation } from '@/app-layer/usecases/erp/payment-obligations';
import { ErpPaymentObligationWithdrawBody } from '@/app-layer/schemas/erp/payment-master.schemas';

type Params = { tenantSlug: string; obligationId: string };

/** Take back a declared amount (P21). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { obligationId } = await params;
        return jsonResponse(await withdrawErpPaymentObligation(ctx, obligationId, ErpPaymentObligationWithdrawBody.parse(await req.json())));
    }),
);
