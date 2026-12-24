import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listHrSteps } from '@/app-layer/usecases/erp/hr/steps';

type Params = { tenantSlug: string; employmentId: string };

/** The caller's own open and done steps for one employment (P22.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { employmentId } = await params;
        return jsonResponse({ items: await listHrSteps(ctx, employmentId) });
    }),
);
