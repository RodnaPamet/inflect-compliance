import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { listMyPayslips } from '@/app-layer/usecases/erp/hr/payroll/payslips';

type Params = { tenantSlug: string };

/** The caller's own approved payslips, without a figure (P23). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.team_view', async (_req: NextRequest, _c, ctx) => {
        return payResponse(await listMyPayslips(ctx));
    }),
);
