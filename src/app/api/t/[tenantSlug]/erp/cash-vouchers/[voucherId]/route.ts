import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpCashVoucher } from '@/app-layer/usecases/erp/cash-vouchers';

type Params = { tenantSlug: string; voucherId: string };

/** One cash voucher, with what its drawer holds while it waits. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (_req: NextRequest, { params }, ctx) => {
        const { voucherId } = await params;
        return jsonResponse(await getErpCashVoucher(ctx, voucherId));
    }),
);
