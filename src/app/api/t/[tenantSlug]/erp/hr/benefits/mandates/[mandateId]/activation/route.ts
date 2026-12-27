import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { activateNoiMandate } from '@/app-layer/usecases/erp/hr/benefits/mandates';
import { BenefitVersionBody } from '@/app-layer/schemas/erp/benefits.schemas';

type Params = { tenantSlug: string; mandateId: string };

/** Put a mandate in force: neither whoever asked for it nor whom it names (P24.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.approve', async (req: NextRequest, { params }, ctx) => {
        const { mandateId } = await params;
        return payResponse(await activateNoiMandate(ctx, mandateId, BenefitVersionBody.parse(await req.json())));
    }),
);
