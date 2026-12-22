import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { approveErpSupplierBill } from '@/app-layer/usecases/erp/supplier-bills';
import { ErpSupplierBillApproveBody } from '@/app-layer/schemas/erp/bill.schemas';

type Params = { tenantSlug: string; billId: string };

/** A second person confirms the fields, acknowledges every flag and approves (P16.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { billId } = await params;
        const body = ErpSupplierBillApproveBody.parse(await req.json());
        return jsonResponse(await approveErpSupplierBill(ctx, billId, body));
    }),
);
