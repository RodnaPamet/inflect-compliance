import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { approveErpTaxPackage, returnErpTaxPackage } from '@/app-layer/usecases/erp/tax-packages';
import { ErpTaxPackageDecisionBody } from '@/app-layer/schemas/erp/tax.schemas';

type Params = { tenantSlug: string; packageId: string };

/** Approve a package, which freezes it, or return it to its preparer (P17.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { packageId } = await params;
        const { outcome, expectedVersion } = ErpTaxPackageDecisionBody.parse(await req.json());
        const decide = outcome === 'APPROVE' ? approveErpTaxPackage : returnErpTaxPackage;
        return jsonResponse(await decide(ctx, packageId, { expectedVersion }));
    }),
);
