import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpTaxPackage } from '@/app-layer/usecases/erp/tax-packages';

type Params = { tenantSlug: string; packageId: string };

/** One package: its boxes, findings, bridge and answers (P17.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { packageId } = await params;
        return jsonResponse(await getErpTaxPackage(ctx, packageId));
    }),
);
