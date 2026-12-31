import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getEmployment } from '@/app-layer/usecases/erp/hr/employments';

type Params = { tenantSlug: string; employmentId: string };

/** One employment: contracts without pay, register events and what the caller may do. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { employmentId } = await params;
        return jsonResponse(await getEmployment(ctx, employmentId));
    }),
);
