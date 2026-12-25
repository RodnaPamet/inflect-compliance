import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { withdrawErpTaxPackage } from '@/app-layer/usecases/erp/tax-packages';
import { ErpTaxWithdrawBody } from '@/app-layer/schemas/erp/tax.schemas';

type Params = { tenantSlug: string; packageId: string };

/** Withdraw a package that was not received by НАП (P17.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { packageId } = await params;
        const input = ErpTaxWithdrawBody.parse(await req.json());
        return jsonResponse(await withdrawErpTaxPackage(ctx, packageId, input));
    }),
);
