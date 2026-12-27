import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { withdrawErpPaymentLimit } from '@/app-layer/usecases/erp/payment-limits';
import { ErpPaymentLimitWithdrawBody } from '@/app-layer/schemas/erp/payment-master.schemas';

type Params = { tenantSlug: string; limitId: string };

/** Take back a payment limit you proposed, before anybody decided it (P21). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { limitId } = await params;
        return jsonResponse(await withdrawErpPaymentLimit(ctx, limitId, ErpPaymentLimitWithdrawBody.parse(await req.json())));
    }),
);
