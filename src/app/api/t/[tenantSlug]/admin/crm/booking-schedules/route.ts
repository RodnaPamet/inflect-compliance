import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { createCrmBookingSchedule, listCrmBookingSchedules } from '@/app-layer/usecases/crm/booking-schedules';
import { CrmBookingScheduleCreateBody, CrmBookingScheduleListQuery } from '@/app-layer/schemas/crm/booking.schemas';

/** Every booking schedule, paused and retired ones too unless `includeInactive=false` (P08.3b). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.team_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const query = CrmBookingScheduleListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listCrmBookingSchedules(ctx, { includeInactive: query.includeInactive ?? true }));
    }),
);

/**
 * Add a schedule for a host on a calendar the host is named on: its zone,
 * weekly hours, closed days, meeting length, buffers, notice, horizon and
 * how long a hold stands (201). Its host and calendar never change.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.team_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmBookingScheduleCreateBody);
        return jsonResponse(await createCrmBookingSchedule(ctx, body), { status: 201 });
    }),
);
