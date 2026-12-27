import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { decideErpPaymentObligation } from '@/app-layer/usecases/erp/payment-obligations';
import { ErpPaymentObligationDecisionBody } from '@/app-layer/schemas/erp/payment-master.schemas';

type Params = { tenantSlug: string; obligationId: string };

/** Approve a declared amount or turn it down (P21). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { obligationId } = await params;
        return jsonResponse(await decideErpPaymentObligation(ctx, obligationId, ErpPaymentObligationDecisionBody.parse(await req.json())));
    }),
);
