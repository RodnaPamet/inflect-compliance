import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { createErpPayee, listErpPayees } from '@/app-layer/usecases/erp/payment-payees';
import { ErpPayeeBody, ErpPayeesQuery } from '@/app-layer/schemas/erp/payment-master.schemas';

type Params = { tenantSlug: string; bookId: string };

/** Who a book pays (P21). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await listErpPayees(ctx, bookId, ErpPayeesQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);

/** Enter a payee for somebody else to verify. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        return jsonResponse(await createErpPayee(ctx, bookId, ErpPayeeBody.parse(await req.json())));
    }),
);
