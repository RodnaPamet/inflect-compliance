import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { getYearSettlement } from '@/app-layer/usecases/erp/hr/year-end/views';

type Params = { tenantSlug: string; settlementId: string };

/** One settlement with its papers and figures (P32.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { settlementId } = await params;
        return payResponse(await getYearSettlement(ctx, settlementId));
    }),
);
