import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { YearApproveBody } from '@/app-layer/schemas/erp/payroll-year-end.schemas';
import { approveYearSettlement } from '@/app-layer/usecases/erp/hr/year-end/settlements';

type Params = { tenantSlug: string; settlementId: string };

/** Approve the exact figures shown, prepared by somebody else (P32.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_approve', async (req: NextRequest, { params }, ctx) => {
        const { settlementId } = await params;
        return payResponse(await approveYearSettlement(ctx, settlementId, YearApproveBody.parse(await req.json())));
    }),
);
