import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { getMyPayslip } from '@/app-layer/usecases/erp/hr/payroll/payslips';

type Params = { tenantSlug: string; payslipId: string };

/** One of the caller's own approved payslips (P23). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.team_view', async (_req: NextRequest, { params }, ctx) => {
        const { payslipId } = await params;
        return payResponse(await getMyPayslip(ctx, payslipId));
    }),
);
