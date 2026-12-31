import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { readLeaveBalance, recordOpeningLeave } from '@/app-layer/usecases/erp/hr/leave';
import { ErpLeaveOpeningBody } from '@/app-layer/schemas/erp/hr-absences.schemas';

type Params = { tenantSlug: string; employmentId: string };

/** One employment's paid leave this year (P22.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { employmentId } = await params;
        return jsonResponse(await readLeaveBalance(ctx, employmentId));
    }),
);

/** Record the leave a person brings in, once (P22.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { employmentId } = await params;
        const body = ErpLeaveOpeningBody.parse(await req.json());
        const made = await recordOpeningLeave(ctx, employmentId, body);
        return jsonResponse(made, { status: made.replayed ? 200 : 201 });
    }),
);
