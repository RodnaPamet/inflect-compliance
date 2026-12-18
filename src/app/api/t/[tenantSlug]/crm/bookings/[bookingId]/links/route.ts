import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { issueCrmBookingLinks } from '@/app-layer/usecases/crm/bookings';
import { CrmBookingLinksBody } from '@/app-layer/schemas/crm/booking.schemas';

/**
 * Issue the customer's links again: a confirm link for a standing hold, a
 * reschedule and a cancel link for a booking that has not started. The
 * unused links of the same purposes are revoked and each new one is shown
 * once; the same command id (`commandId` or the `Idempotency-Key` header)
 * answers again without them (P08.3b).
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, bookingId: string }>('crm.accounts_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmBookingLinksBody);
        const commandId = body.commandId ?? req.headers.get('idempotency-key') ?? '';
        const result = await issueCrmBookingLinks(ctx, params.bookingId, { commandId });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
