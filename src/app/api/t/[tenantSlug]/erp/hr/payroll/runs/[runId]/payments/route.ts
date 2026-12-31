import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { SalaryPaymentsBody } from '@/app-layer/schemas/erp/declaration-payments.schemas';
import { readSalaryPayments, registerSalaryPayments } from '@/app-layer/usecases/erp/hr/payroll/instruction-payments';

type Params = { tenantSlug: string; runId: string };

/** Each salary instruction of a run and where its payment is; the usecase asks the treasury key too (P24). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { runId } = await params;
        return payResponse(await readSalaryPayments(ctx, runId));
    }),
);

/** Turn a run's instructions into amounts to pay; the usecase asks payroll, bank and treasury (P24). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, { params }, ctx) => {
        const { runId } = await params;
        const { commandId, ...input } = SalaryPaymentsBody.parse(await req.json());
        const done = await registerSalaryPayments(ctx, runId, { ...input, commandId: commandId ?? req.headers.get('idempotency-key') ?? '' });
        return payResponse(done, done.items.some((i) => i.outcome === 'CREATED') ? 201 : 200);
    }),
);
