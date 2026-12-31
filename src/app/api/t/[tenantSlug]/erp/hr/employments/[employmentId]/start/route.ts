import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { startEmployment } from '@/app-layer/usecases/erp/hr/employments';
import { HrEmploymentStartBody } from '@/app-layer/schemas/erp/hr-employments.schemas';

type Params = { tenantSlug: string; employmentId: string };

/** Record the day the person started, once the register accepted the hire. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { employmentId } = await params;
        const body = HrEmploymentStartBody.parse(await req.json());
        return jsonResponse(await startEmployment(ctx, employmentId, body));
    }),
);
