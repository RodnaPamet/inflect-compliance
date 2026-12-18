import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listCrmBookingSchedules } from '@/app-layer/usecases/crm/booking-schedules';

/** The workspace's active booking schedules, for a seller choosing where to book (P08.3b). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.view', async (_req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listCrmBookingSchedules(ctx));
    }),
);
