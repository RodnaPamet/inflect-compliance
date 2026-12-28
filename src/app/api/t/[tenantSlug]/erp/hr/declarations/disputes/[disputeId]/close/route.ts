import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { DisputeCloseBody } from '@/app-layer/schemas/erp/declaration-payments.schemas';
import { closeDeclarationDispute } from '@/app-layer/usecases/erp/hr/declarations/disputes';

type Params = { tenantSlug: string; disputeId: string };

/** Close a dispute, by somebody who prepared none of the month's declarations (P24). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_approve', async (req: NextRequest, { params }, ctx) => {
        const { disputeId } = await params;
        return payResponse(await closeDeclarationDispute(ctx, disputeId, DisputeCloseBody.parse(await req.json())));
    }),
);
