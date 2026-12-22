import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { postErpSupplierBill } from '@/app-layer/usecases/erp/document-posting';
import { ErpBillPostingBody } from '@/app-layer/schemas/erp/posting.schemas';

type Params = { tenantSlug: string; billId: string };

/** Post an approved supplier bill's expense, tax and payable to the ledger (P16.3a). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { billId } = await params;
        const body = ErpBillPostingBody.parse(await req.json());
        return jsonResponse(await postErpSupplierBill(ctx, billId, body));
    }),
);
