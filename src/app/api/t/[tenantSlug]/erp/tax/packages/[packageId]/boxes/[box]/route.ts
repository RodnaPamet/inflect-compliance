import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpTaxBox } from '@/app-layer/usecases/erp/tax-packages';

type Params = { tenantSlug: string; packageId: string; box: string };

/** The documents behind one box of the return (P17.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { packageId, box } = await params;
        return jsonResponse(await getErpTaxBox(ctx, packageId, box));
    }),
);
