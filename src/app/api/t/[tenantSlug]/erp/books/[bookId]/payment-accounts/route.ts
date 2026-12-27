import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpPaymentAccounts } from '@/app-layer/usecases/erp/payment-limits';

type Params = { tenantSlug: string; bookId: string };

/** The bank accounts a payment may leave from, named without a balance (P21). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (_req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await listErpPaymentAccounts(ctx, bookId));
    }),
);
