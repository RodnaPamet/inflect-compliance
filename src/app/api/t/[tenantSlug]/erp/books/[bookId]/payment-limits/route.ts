import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { proposeErpPaymentLimit, listErpPaymentLimits } from '@/app-layer/usecases/erp/payment-limits';
import { ErpPaymentLimitBody, ErpPaymentLimitsQuery } from '@/app-layer/schemas/erp/payment-master.schemas';

type Params = { tenantSlug: string; bookId: string };

/** What each bank account may pay (P21). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await listErpPaymentLimits(ctx, bookId, ErpPaymentLimitsQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);

/** Propose a payment limit for somebody else to decide. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await proposeErpPaymentLimit(ctx, bookId, ErpPaymentLimitBody.parse(await req.json())));
    }),
);
