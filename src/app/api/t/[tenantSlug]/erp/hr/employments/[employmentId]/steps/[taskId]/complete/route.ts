import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { completeHrStep } from '@/app-layer/usecases/erp/hr/steps';
import { HrEmptyBody } from '@/app-layer/schemas/erp/hr-events.schemas';

type Params = { tenantSlug: string; employmentId: string; taskId: string };

/** Mark one onboarding or offboarding step done (P22.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { employmentId, taskId } = await params;
        HrEmptyBody.parse(await req.json().catch(() => ({})));
        return jsonResponse(await completeHrStep(ctx, employmentId, taskId));
    }),
);
