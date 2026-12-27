import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { decideErpPaymentLimit } from '@/app-layer/usecases/erp/payment-limits';
import { ErpPaymentLimitDecisionBody } from '@/app-layer/schemas/erp/payment-master.schemas';

type Params = { tenantSlug: string; limitId: string };

/** Put a proposed payment limit in force or turn it down (P21). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { limitId } = await params;
        return jsonResponse(await decideErpPaymentLimit(ctx, limitId, ErpPaymentLimitDecisionBody.parse(await req.json())));
    }),
);
