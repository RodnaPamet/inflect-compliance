import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { recordCrmBookingOutcome } from '@/app-layer/usecases/crm/bookings';
import { CrmBookingOutcomeBody } from '@/app-layer/schemas/crm/booking.schemas';

/** Record once whether a confirmed meeting that has started happened, naming the version read (P08.3b). */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, bookingId: string }>('crm.accounts_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmBookingOutcomeBody);
        return jsonResponse(await recordCrmBookingOutcome(ctx, params.bookingId, body));
    }),
);
