import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { postErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-posting';

type Params = { tenantSlug: string; runId: string };

/** Post an approved run to the ledger, once; the usecase asks a payroll key too (P23). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (_req: NextRequest, { params }, ctx) => {
        const { runId } = await params;
        return payResponse(await postErpPayRun(ctx, runId));
    }),
);
