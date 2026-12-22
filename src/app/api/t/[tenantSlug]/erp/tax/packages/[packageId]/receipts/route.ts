import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { recordErpTaxReceipt } from '@/app-layer/usecases/erp/tax-filings';
import { ErpTaxReceiptBody } from '@/app-layer/schemas/erp/tax.schemas';

type Params = { tenantSlug: string; packageId: string };

/** Record НАП's incoming number. It does not close the filing (P17.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.filings_manage', async (req: NextRequest, { params }, ctx) => {
        const { packageId } = await params;
        const input = ErpTaxReceiptBody.parse(await req.json());
        return jsonResponse(await recordErpTaxReceipt(ctx, packageId, input));
    }),
);
