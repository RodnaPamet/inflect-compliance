import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { restrictEmployment } from '@/app-layer/usecases/erp/hr/employments';
import { HrEmploymentVersionBody } from '@/app-layer/schemas/erp/hr-employments.schemas';

type Params = { tenantSlug: string; employmentId: string };

/** Restrict an employment to payroll readers, for good. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { employmentId } = await params;
        const body = HrEmploymentVersionBody.parse(await req.json());
        return jsonResponse(await restrictEmployment(ctx, employmentId, body));
    }),
);
