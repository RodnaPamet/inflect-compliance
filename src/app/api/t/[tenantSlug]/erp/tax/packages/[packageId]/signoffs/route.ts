import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { signErpTaxDifference } from '@/app-layer/usecases/erp/tax-packages';
import { ErpTaxSignoffBody } from '@/app-layer/schemas/erp/tax.schemas';

type Params = { tenantSlug: string; packageId: string };

/** Sign off a difference between the ledger and the return (P17.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { packageId } = await params;
        const input = ErpTaxSignoffBody.parse(await req.json());
        return jsonResponse(await signErpTaxDifference(ctx, packageId, input));
    }),
);
