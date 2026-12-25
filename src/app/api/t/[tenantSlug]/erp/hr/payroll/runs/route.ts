import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { listErpPayRuns } from '@/app-layer/usecases/erp/hr/payroll/run-views';
import { prepareErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/runs';
import { PayRunListQuery, PayRunPrepareBody } from '@/app-layer/schemas/erp/payroll.schemas';

type Params = { tenantSlug: string };

/** An employer's pay runs, the latest first (P23). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, _c, ctx) => {
        const query = PayRunListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return payResponse(await listErpPayRuns(ctx, query));
    }),
);

/** Freeze an approved month and calculate it; the same command replays (P23). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_prepare', async (req: NextRequest, _c, ctx) => {
        const { commandId, ...input } = PayRunPrepareBody.parse(await req.json());
        const run = await prepareErpPayRun(ctx, { ...input, commandId: commandId ?? req.headers.get('idempotency-key') ?? '' });
        return payResponse(run, run.replayed ? 200 : 201);
    }),
);
