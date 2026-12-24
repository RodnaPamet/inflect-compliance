import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { decideErpPayrollProfile } from '@/app-layer/usecases/erp/hr/payroll/profiles';
import { PayrollProfileDecisionBody } from '@/app-layer/schemas/erp/payroll.schemas';

type Params = { tenantSlug: string; profileId: string };

/** Approve or reject what somebody else proposed (P23). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_approve', async (req: NextRequest, { params }, ctx) => {
        const { profileId } = await params;
        const body = PayrollProfileDecisionBody.parse(await req.json());
        return payResponse(await decideErpPayrollProfile(ctx, profileId, body));
    }),
);
