import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { readBenefitDetails, saveBenefitDetails } from '@/app-layer/usecases/erp/hr/benefits/details';
import { BenefitDetailsBody } from '@/app-layer/schemas/erp/benefits.schemas';

type Params = { tenantSlug: string; employmentId: string };

/** Where a person lives and which account they named for benefits (P24.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { employmentId } = await params;
        return payResponse(await readBenefitDetails(ctx, employmentId));
    }),
);

/** Record the address and the account declared for benefits (P24.2). */
export const PUT = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { employmentId } = await params;
        return payResponse(await saveBenefitDetails(ctx, employmentId, BenefitDetailsBody.parse(await req.json())));
    }),
);
