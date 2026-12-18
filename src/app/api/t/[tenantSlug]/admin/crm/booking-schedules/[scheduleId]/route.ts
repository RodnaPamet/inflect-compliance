import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { getCrmBookingSchedule, updateCrmBookingSchedule } from '@/app-layer/usecases/crm/booking-schedules';
import { CrmBookingScheduleUpdateBody } from '@/app-layer/schemas/crm/booking.schemas';

/** One booking schedule, whatever its status (P08.3b). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, scheduleId: string }>('crm.team_manage', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCrmBookingSchedule(ctx, params.scheduleId));
    }),
);

/**
 * Change a schedule's rules, pause, resume or retire it, naming the version
 * read (409 `CRM_STALE_VERSION` with the latest). No booking moves; retired
 * is final.
 */
export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, scheduleId: string }>('crm.team_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmBookingScheduleUpdateBody);
        return jsonResponse(await updateCrmBookingSchedule(ctx, params.scheduleId, body));
    }),
);
