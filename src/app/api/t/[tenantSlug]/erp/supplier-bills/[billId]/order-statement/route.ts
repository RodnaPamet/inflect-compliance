import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpBillOrderStatement, stateErpBillNotForOrder } from '@/app-layer/usecases/erp/bill-order-statements';
import { ErpBillOrderStatementBody } from '@/app-layer/schemas/erp/bill-order-statement.schemas';

type Params = { tenantSlug: string; billId: string };

/** What was said about the bill, and its supplier's open orders (Inflect Business P25.3f). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { billId } = await params;
        return jsonResponse(await getErpBillOrderStatement(ctx, billId));
    }),
);

/** State that the bill is not for goods on an order. 201 for a new statement, 200 for a replay. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { billId } = await params;
        const result = await stateErpBillNotForOrder(ctx, billId, ErpBillOrderStatementBody.parse(await req.json()));
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
