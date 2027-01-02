import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { YearDiscardBody } from '@/app-layer/schemas/erp/payroll-year-end.schemas';
import { discardYearSettlement } from '@/app-layer/usecases/erp/hr/year-end/settlements';

type Params = { tenantSlug: string; settlementId: string };

/** Put a prepared settlement aside, by whoever prepares or approves payroll (P32.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>({ keys: ['erp_hr.payroll_prepare', 'erp_hr.payroll_approve'], mode: 'any' }, async (req: NextRequest, { params }, ctx) => {
        const { settlementId } = await params;
        return payResponse(await discardYearSettlement(ctx, settlementId, YearDiscardBody.parse(await req.json())));
    }),
);
