import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getCrmBooking } from '@/app-layer/usecases/crm/bookings';

/** One booking the caller may see, whether the calendar now takes its time, and what the caller may do (P08.3b). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, bookingId: string }>('crm.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCrmBooking(ctx, params.bookingId));
    }),
);
