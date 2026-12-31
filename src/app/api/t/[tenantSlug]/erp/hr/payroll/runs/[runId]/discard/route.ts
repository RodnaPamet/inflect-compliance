import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { discardErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-decisions';
import { PayRunDiscardBody } from '@/app-layer/schemas/erp/payroll.schemas';

type Params = { tenantSlug: string; runId: string };

/** Put a run aside before it is approved; whoever prepares or approves payroll may (P23). */
export const POST = withApiErrorHandling(
    requirePermission<Params>({ keys: ['erp_hr.payroll_prepare', 'erp_hr.payroll_approve'], mode: 'any' }, async (req: NextRequest, { params }, ctx) => {
        const { runId } = await params;
        const body = PayRunDiscardBody.parse(await req.json());
        return payResponse(await discardErpPayRun(ctx, runId, body));
    }),
);
