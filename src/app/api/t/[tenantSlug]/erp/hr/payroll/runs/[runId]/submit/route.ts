import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { submitErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-decisions';
import { PayRunVersionBody } from '@/app-layer/schemas/erp/payroll.schemas';

type Params = { tenantSlug: string; runId: string };

/** Hand a prepared run over for approval (P23). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_prepare', async (req: NextRequest, { params }, ctx) => {
        const { runId } = await params;
        const body = PayRunVersionBody.parse(await req.json());
        return payResponse(await submitErpPayRun(ctx, runId, body));
    }),
);
