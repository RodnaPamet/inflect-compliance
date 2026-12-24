import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { completeErpSalaryInstructions, readSalaryInstructionsForPayment } from '@/app-layer/usecases/erp/hr/payroll/instructions';

type Params = { tenantSlug: string; runId: string };

/** Whom an approved run pays, how much and where; the usecase asks the bank key too (P23). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { runId } = await params;
        return payResponse(await readSalaryInstructionsForPayment(ctx, { runId }));
    }),
);

/** Write the instructions an approval left out while they were paused (P23). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_approve', async (_req: NextRequest, { params }, ctx) => {
        const { runId } = await params;
        const made = await completeErpSalaryInstructions(ctx, runId);
        return payResponse(made, made.written ? 201 : 200);
    }),
);
