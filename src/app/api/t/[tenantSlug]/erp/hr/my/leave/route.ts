import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { readMyLeave, requestMyLeave } from '@/app-layer/usecases/erp/hr/leave';
import { ErpMyLeaveRequestBody } from '@/app-layer/schemas/erp/hr-absences.schemas';

/** The caller's own leave (P22.3). */
export const GET = withApiErrorHandling(
    requirePermission('erp_hr.team_view', async (_req: NextRequest, _args, ctx) => {
        return jsonResponse(await readMyLeave(ctx));
    }),
);

/** Ask for one's own leave (P22.3). */
export const POST = withApiErrorHandling(
    requirePermission('erp_hr.team_view', async (req: NextRequest, _args, ctx) => {
        const body = ErpMyLeaveRequestBody.parse(await req.json());
        const made = await requestMyLeave(ctx, body);
        return jsonResponse(made, { status: made.replayed ? 200 : 201 });
    }),
);
