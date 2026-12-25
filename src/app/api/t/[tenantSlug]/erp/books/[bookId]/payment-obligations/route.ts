import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { createErpPaymentObligation, listErpPaymentObligations } from '@/app-layer/usecases/erp/payment-obligations';
import { ErpPaymentObligationBody, ErpPaymentObligationsQuery } from '@/app-layer/schemas/erp/payment-master.schemas';

type Params = { tenantSlug: string; bookId: string };

/** Taxes and salaries to pay (P21). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await listErpPaymentObligations(ctx, bookId, ErpPaymentObligationsQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);

/** Declare a tax or a salary for somebody else to approve. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await createErpPaymentObligation(ctx, bookId, ErpPaymentObligationBody.parse(await req.json())));
    }),
);
