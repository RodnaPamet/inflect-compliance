import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { planShifts } from '@/app-layer/usecases/erp/hr/shifts';
import { ErpShiftPlanBody } from '@/app-layer/schemas/erp/hr-time.schemas';

type Params = { tenantSlug: string };

/** Plan the contract's shifts over a span; the same command replays (P22.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, _c, ctx) => {
        const body = ErpShiftPlanBody.parse(await req.json());
        const planned = await planShifts(ctx, body);
        return jsonResponse(planned, { status: planned.replayed ? 200 : 201 });
    }),
);
