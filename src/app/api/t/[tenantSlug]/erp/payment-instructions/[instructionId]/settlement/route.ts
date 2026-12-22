import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpPaymentSettlementLinkBody } from '@/app-layer/schemas/erp/payment-dispatch.schemas';
import { linkErpPaymentSettlement } from '@/app-layer/usecases/erp/payment-settlement';

type Params = { tenantSlug: string; instructionId: string };

/** Say which payment an approved bank match's money was, where that was not certain. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { instructionId } = await params;
        return jsonResponse(await linkErpPaymentSettlement(ctx, instructionId, ErpPaymentSettlementLinkBody.parse(await req.json())));
    }),
);
