import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { rejectErpSupplierBill } from '@/app-layer/usecases/erp/supplier-bills';
import { ErpSupplierBillRejectBody } from '@/app-layer/schemas/erp/bill.schemas';

type Params = { tenantSlug: string; billId: string };

/** Reject a captured bill with a closed reason, a duplicate among them (P16.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { billId } = await params;
        const body = ErpSupplierBillRejectBody.parse(await req.json());
        return jsonResponse(await rejectErpSupplierBill(ctx, billId, body));
    }),
);
