import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { compareErpPayRunWithLastMonth } from '@/app-layer/usecases/erp/hr/payroll/run-views';

type Params = { tenantSlug: string; runId: string };

/** A run beside the month before it (P23). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { runId } = await params;
        return payResponse(await compareErpPayRunWithLastMonth(ctx, runId));
    }),
);
