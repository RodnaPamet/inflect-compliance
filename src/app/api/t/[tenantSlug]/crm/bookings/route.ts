import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { holdCrmBooking, listCrmBookings } from '@/app-layer/usecases/crm/bookings';
import { CrmBookingHoldBody, CrmBookingListQuery } from '@/app-layer/schemas/crm/booking.schemas';

/** The bookings the caller may see, by start (P08.3b). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.view', async (req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listCrmBookings(ctx, CrmBookingListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);

/**
 * Hold an offered time for a person until the customer confirms it with the
 * link in the answer, shown once (201). The same command id (`commandId` or
 * the `Idempotency-Key` header) with the same hold answers it again without
 * the link (200); another hold under it is 409 `CRM_BOOKING_COMMAND_REUSED`.
 * A time just taken is 409 `CRM_BOOKING_SLOT_TAKEN`.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.accounts_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmBookingHoldBody);
        const commandId = body.commandId ?? req.headers.get('idempotency-key') ?? '';
        const result = await holdCrmBooking(ctx, { ...body, commandId });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
