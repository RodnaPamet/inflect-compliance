import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { endErpPayComponent } from '@/app-layer/usecases/erp/hr/payroll/components';
import { PayComponentEndBody } from '@/app-layer/schemas/erp/payroll.schemas';

type Params = { tenantSlug: string; componentId: string };

/** End a component after a month (P23). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_prepare', async (req: NextRequest, { params }, ctx) => {
        const { componentId } = await params;
        const { employmentId, ...input } = PayComponentEndBody.parse(await req.json());
        return payResponse(await endErpPayComponent(ctx, employmentId, componentId, input));
    }),
);
