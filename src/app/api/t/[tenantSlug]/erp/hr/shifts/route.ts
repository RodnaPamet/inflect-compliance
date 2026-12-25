import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listShifts, recordShift } from '@/app-layer/usecases/erp/hr/shifts';
import { ErpShiftListQuery, ErpShiftRecordBody } from '@/app-layer/schemas/erp/hr-time.schemas';

type Params = { tenantSlug: string };

/** Planned and worked shifts, the latest day first (P22.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, _c, ctx) => {
        const query = ErpShiftListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listShifts(ctx, query));
    }),
);

/** Record one shift; the same command replays (P22.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, _c, ctx) => {
        const body = ErpShiftRecordBody.parse(await req.json());
        const shift = await recordShift(ctx, body);
        return jsonResponse(shift, { status: shift.replayed ? 200 : 201 });
    }),
);
