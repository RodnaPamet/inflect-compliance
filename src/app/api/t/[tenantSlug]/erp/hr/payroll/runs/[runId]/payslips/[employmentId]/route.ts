import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { getErpPayslipOfRun } from '@/app-layer/usecases/erp/hr/payroll/payslips';

type Params = { tenantSlug: string; runId: string; employmentId: string };

/** One person's payslip in one run, with every step (P23). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { runId, employmentId } = await params;
        return payResponse(await getErpPayslipOfRun(ctx, runId, employmentId));
    }),
);
