import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { revokeNoiMandate } from '@/app-layer/usecases/erp/hr/benefits/mandates';
import { NoiMandateRevocationBody } from '@/app-layer/schemas/erp/benefits.schemas';

type Params = { tenantSlug: string; mandateId: string };

/** End a mandate at once (P24.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { mandateId } = await params;
        return payResponse(await revokeNoiMandate(ctx, mandateId, NoiMandateRevocationBody.parse(await req.json())));
    }),
);
