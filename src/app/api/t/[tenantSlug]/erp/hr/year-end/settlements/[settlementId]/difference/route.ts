import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { YearDifferenceBody } from '@/app-layer/schemas/erp/payroll-year-end.schemas';
import { recordYearDifference } from '@/app-layer/usecases/erp/hr/year-end/settlements';

type Params = { tenantSlug: string; settlementId: string };

/** Record what of the difference was withheld or given back by 31 January (P32.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_prepare', async (req: NextRequest, { params }, ctx) => {
        const { settlementId } = await params;
        return payResponse(await recordYearDifference(ctx, settlementId, YearDifferenceBody.parse(await req.json())));
    }),
);
