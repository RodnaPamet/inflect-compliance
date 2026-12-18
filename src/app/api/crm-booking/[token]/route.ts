import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { CRM_BOOKING_LINK_ACT_LIMIT, CRM_BOOKING_LINK_READ_LIMIT } from '@/lib/security/rate-limit';
import { enforceRateLimit, getClientIp, isRateLimitBypassed } from '@/lib/security/rate-limit-middleware';
import { CrmBookingLinkActBody, CrmBookingLinkQuery } from '@/app-layer/schemas/crm/booking.schemas';
import { actOnCrmBookingLink, readCrmBookingLink } from '@/app-layer/usecases/crm/booking-public';

export const runtime = 'nodejs';

// PUBLIC unauthenticated (Inflect Business P08.3b): a customer opens the
// booking link a seller sent, and confirms the held time, moves the booking
// or cancels it. The token is the only thing that names the workspace; the
// usecase finds the link by the token's SHA-256, asks that the workspace
// holds CRM now and that the host may still read CRM, and works as CRM's
// own system principal on that one booking. A link is spent by its one use;
// using it again answers what it did. Every refusal of the link reads 404,
// and the answer never carries a name, an address or the host's calendar.
//
// `withApiErrorHandling` throttles only mutations, so the read is throttled
// here, per IP; using a link has its own, stricter budget.
function applyReadRateLimit(req: NextRequest): NextResponse | null {
    if (isRateLimitBypassed()) return null;
    const enforcement = enforceRateLimit(req, {
        scope: 'crm-booking-link-read',
        config: CRM_BOOKING_LINK_READ_LIMIT,
        ip: getClientIp(req),
    });
    return enforcement.response ?? null;
}

const NO_STORE = { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer' };

export const GET = withApiErrorHandling(
    async (req: NextRequest, { params }: { params: Promise<{ token: string }> }) => {
        const { token } = await params;
        const limited = applyReadRateLimit(req);
        if (limited) return limited;
        const query = CrmBookingLinkQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await readCrmBookingLink(token, query), { headers: NO_STORE });
    },
);

export const POST = withApiErrorHandling(
    async (req: NextRequest, { params }: { params: Promise<{ token: string }> }) => {
        const { token } = await params;
        const body = await parseJsonBody(req, CrmBookingLinkActBody);
        return jsonResponse(await actOnCrmBookingLink(token, body), { headers: NO_STORE });
    },
    { rateLimit: { config: CRM_BOOKING_LINK_ACT_LIMIT, scope: 'crm-booking-link-act' } },
);
