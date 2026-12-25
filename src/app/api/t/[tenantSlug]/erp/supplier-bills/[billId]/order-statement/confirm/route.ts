import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { confirmErpBillOrderStatement } from '@/app-layer/usecases/erp/bill-order-statements';
import { ErpBillOrderStatementConfirmBody } from '@/app-layer/schemas/erp/bill-order-statement.schemas';

type Params = { tenantSlug: string; billId: string };

/** Confirm, as a second person, that the bill is not for goods on an order (Inflect Business P25.3f). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_inventory.approve', async (req: NextRequest, { params }, ctx) => {
        const { billId } = await params;
        return jsonResponse(await confirmErpBillOrderStatement(ctx, billId, ErpBillOrderStatementConfirmBody.parse(await req.json())));
    }),
);
