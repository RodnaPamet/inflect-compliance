import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { YearApproveBody } from '@/app-layer/schemas/erp/payroll-year-end.schemas';
import { approveYearStatement } from '@/app-layer/usecases/erp/hr/year-end/statements';

type Params = { tenantSlug: string; statementId: string };

/** Approve the exact statement shown, prepared by somebody else (P32.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_approve', async (req: NextRequest, { params }, ctx) => {
        const { statementId } = await params;
        return payResponse(await approveYearStatement(ctx, statementId, YearApproveBody.parse(await req.json())));
    }),
);
