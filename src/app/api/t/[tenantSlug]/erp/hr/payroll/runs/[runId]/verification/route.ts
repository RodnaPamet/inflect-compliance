import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { verifyErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/verify';

type Params = { tenantSlug: string; runId: string };

/** Calculate a run again from what it froze, and say whether every line is the same (P23). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { runId } = await params;
        return payResponse(await verifyErpPayRun(ctx, runId));
    }),
);
