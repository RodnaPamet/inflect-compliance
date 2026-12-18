import { getTenantCtx } from '@/app-layer/context';
import { listCrmBookingSchedules } from '@/app-layer/usecases/crm/booking-schedules';
import { listCrmBookings } from '@/app-layer/usecases/crm/bookings';
import { holdsCrmKey } from '@/app-layer/usecases/crm/policy';
import { toWire } from '@/lib/crm/accounting/screens';
import { bookingListPath, bookingRecordIdOf, bookingStatusOf, bookingViewOf, type BookingListQuery } from './bookings-ui';
import { BookingsClient } from './BookingsClient';

export const dynamic = 'force-dynamic';

/**
 * CRM's bookings (Inflect Business P08.3c): the meetings held for customers
 * on the team's booking schedules, what is coming, the coming ones the host's
 * calendar now disagrees with, and the last thirty days. A seller holds an
 * offered time for a person and hands the customer the confirm link; nothing
 * is sent from here.
 *
 * The list is read here, through the usecase the API uses, for the view and
 * the filters in the URL; the browser then asks the API with the same path.
 */
export default async function CrmBookingsPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const sp = await searchParams;
    const ctx = await getTenantCtx({ tenantSlug });
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

    const query: BookingListQuery = {
        view: bookingViewOf(first(sp.view)),
        scheduleId: bookingRecordIdOf(first(sp.schedule)),
        status: bookingStatusOf(first(sp.status)),
    };
    const now = new Date();
    const path = bookingListPath(query, now);
    const apiQuery = Object.fromEntries(new URL(path, 'http://x').searchParams.entries());
    const [list, schedules] = await Promise.all([
        listCrmBookings(ctx, {
            ...(apiQuery.from ? { from: apiQuery.from } : {}),
            ...(apiQuery.to ? { to: apiQuery.to } : {}),
            ...(query.view === 'conflicts' ? { conflictsOnly: true } : {}),
            ...(query.scheduleId ? { scheduleId: query.scheduleId } : {}),
            ...(query.status ? { status: query.status } : {}),
        }),
        listCrmBookingSchedules(ctx),
    ]);

    return (
        <BookingsClient
            initial={toWire(list)}
            initialPath={path}
            listedAt={now.toISOString()}
            initialLocation={{ view: query.view, booking: bookingRecordIdOf(first(sp.booking)) }}
            initialFilters={{
                ...(query.scheduleId ? { schedule: query.scheduleId } : {}),
                ...(query.status ? { status: query.status } : {}),
            }}
            schedules={schedules.items.map((s) => toWire(s))}
            mayBook={holdsCrmKey(ctx, 'accounts_manage')}
        />
    );
}
