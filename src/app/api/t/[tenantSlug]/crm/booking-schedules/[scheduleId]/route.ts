import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getCrmBookingSchedule } from '@/app-layer/usecases/crm/booking-schedules';

/** One active booking schedule: its host, zone, hours and rules (P08.3b). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, scheduleId: string }>('crm.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCrmBookingSchedule(ctx, params.scheduleId));
    }),
);
