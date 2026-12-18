import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { cancelCrmBooking } from '@/app-layer/usecases/crm/bookings';
import { CrmBookingCancelBody } from '@/app-layer/schemas/crm/booking.schemas';

/** Cancel a hold or a booking that has not started, naming the version read; its unused links are revoked (P08.3b). */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, bookingId: string }>('crm.accounts_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmBookingCancelBody);
        return jsonResponse(await cancelCrmBooking(ctx, params.bookingId, body));
    }),
);
