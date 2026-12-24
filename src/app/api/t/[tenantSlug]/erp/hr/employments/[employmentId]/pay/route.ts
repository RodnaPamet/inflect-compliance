import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { readPay } from '@/app-layer/usecases/erp/hr/contracts';

type Params = { tenantSlug: string; employmentId: string };

/** What each contract version pays. The usecase asks for the payroll key. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { employmentId } = await params;
        return jsonResponse(await readPay(ctx, employmentId));
    }),
);
