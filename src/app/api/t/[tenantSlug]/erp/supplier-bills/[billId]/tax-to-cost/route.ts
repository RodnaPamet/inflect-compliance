import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { moveErpBillTaxToCost } from '@/app-layer/usecases/erp/bill-tax-to-cost';
import { ErpBillTaxToCostBody } from '@/app-layer/schemas/erp/posting.schemas';

type Params = { tenantSlug: string; billId: string };

/** Move the part of a posted bill's VAT that no return takes to the cost of what was bought. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { billId } = await params;
        const body = ErpBillTaxToCostBody.parse(await req.json());
        return jsonResponse(await moveErpBillTaxToCost(ctx, billId, body));
    }),
);
