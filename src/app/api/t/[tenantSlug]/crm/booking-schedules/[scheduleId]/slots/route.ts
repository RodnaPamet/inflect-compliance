import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listCrmBookingSlots } from '@/app-layer/usecases/crm/booking-schedules';
import { CrmBookingSlotQuery } from '@/app-layer/schemas/crm/booking.schemas';

/**
 * The times a schedule offers over 1 to 14 of its local days (`fromDate`,
 * `days`), after its host's busy times and bookings (P08.3b). Nothing is
 * offered while the calendar is not fresh; `state` and `freshness` say why.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, scheduleId: string }>('crm.view', async (req: NextRequest, { params }, ctx) => {
        const query = CrmBookingSlotQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listCrmBookingSlots(ctx, params.scheduleId, query));
    }),
);
