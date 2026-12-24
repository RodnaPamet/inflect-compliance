import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { prepareErpPayRunCorrection } from '@/app-layer/usecases/erp/hr/payroll/runs';
import { PayRunPrepareBody } from '@/app-layer/schemas/erp/payroll.schemas';

type Params = { tenantSlug: string };

/** Calculate the difference a changed month makes, as a run of its own (P23). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_prepare', async (req: NextRequest, _c, ctx) => {
        const { commandId, ...input } = PayRunPrepareBody.parse(await req.json());
        const run = await prepareErpPayRunCorrection(ctx, { ...input, commandId: commandId ?? req.headers.get('idempotency-key') ?? '' });
        return payResponse(run, run.replayed ? 200 : 201);
    }),
);
