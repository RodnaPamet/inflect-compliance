import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { decideErpOvertimeAgreement } from '@/app-layer/usecases/erp/hr/payroll/overtime-agreements';
import { PayrollProfileDecisionBody } from '@/app-layer/schemas/erp/payroll.schemas';

type Params = { tenantSlug: string; agreementId: string };

/** Approve or reject the hours somebody else proposed (P32.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_approve', async (req: NextRequest, { params }, ctx) => {
        const { agreementId } = await params;
        const body = PayrollProfileDecisionBody.parse(await req.json());
        return payResponse(await decideErpOvertimeAgreement(ctx, agreementId, body));
    }),
);
