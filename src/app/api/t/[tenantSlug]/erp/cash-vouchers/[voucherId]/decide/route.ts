import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpCashVoucherDecisionBody } from '@/app-layer/schemas/erp/cash.schemas';
import { decideErpCashVoucher } from '@/app-layer/usecases/erp/cash-vouchers';

type Params = { tenantSlug: string; voucherId: string };

/** Approve and post a cash voucher, or reject it. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { voucherId } = await params;
        return jsonResponse(await decideErpCashVoucher(ctx, voucherId, ErpCashVoucherDecisionBody.parse(await req.json())));
    }),
);
