import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { linkEmploymentAccount } from '@/app-layer/usecases/erp/hr/employments';
import { HrEmploymentAccountBody } from '@/app-layer/schemas/erp/hr-employments.schemas';

type Params = { tenantSlug: string; employmentId: string };

/** Link the person's own account, or unlink it with null. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { employmentId } = await params;
        const body = HrEmploymentAccountBody.parse(await req.json());
        return jsonResponse(await linkEmploymentAccount(ctx, employmentId, body));
    }),
);
