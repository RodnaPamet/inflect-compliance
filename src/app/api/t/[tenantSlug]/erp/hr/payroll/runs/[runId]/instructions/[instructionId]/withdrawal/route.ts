import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { withdrawErpSalaryInstruction } from '@/app-layer/usecases/erp/hr/payroll/instructions';
import { SalaryInstructionWithdrawalBody } from '@/app-layer/schemas/erp/payroll.schemas';

type Params = { tenantSlug: string; runId: string; instructionId: string };

/** Take back one payment instruction that was not paid (P23). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_approve', async (req: NextRequest, { params }, ctx) => {
        const { runId, instructionId } = await params;
        const body = SalaryInstructionWithdrawalBody.parse(await req.json());
        return payResponse(await withdrawErpSalaryInstruction(ctx, runId, instructionId, body));
    }),
);
