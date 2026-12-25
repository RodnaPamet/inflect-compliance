import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { terminateEmployment } from '@/app-layer/usecases/erp/hr/employments';
import { HrTerminationBody } from '@/app-layer/schemas/erp/hr-employments.schemas';

type Params = { tenantSlug: string; employmentId: string };

/** Record a termination and its last day. No account and no HR directory row changes. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { employmentId } = await params;
        const body = HrTerminationBody.parse(await req.json());
        return jsonResponse(await terminateEmployment(ctx, employmentId, body));
    }),
);
