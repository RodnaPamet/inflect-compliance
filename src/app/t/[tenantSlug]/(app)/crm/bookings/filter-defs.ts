/**
 * The CRM bookings list's toolbar filters (Inflect Business P08.3c): which
 * schedule and which status the list shows. Upcoming, conflicts and past are
 * the page's segmented view rather than a filter, because the list always
 * shows exactly one of them.
 *
 * Both filters are read by the server (`scheduleId` and `status` on the list
 * API), so the list holds exactly the bookings the filters name.
 */
import { createTypedFilterDefs } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { CalendarClock, CircleDot } from 'lucide-react';
import { BOOKING_STATUS_VALUES } from './bookings-ui';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

export const CRM_BOOKING_FILTER_KEYS = ['schedule', 'status'] as const;

function bookingFilterDefsInput(t: T, tGroup: TGroup, schedules: ReadonlyArray<{ id: string; label: string }>) {
    return {
        schedule: {
            label: t('crm.bookings.filters.schedule'),
            description: t('crm.bookings.filters.scheduleDesc'),
            group: tGroup('attributes'),
            icon: CalendarClock,
            options: schedules.map((s) => ({ value: s.id, label: s.label })),
            multiple: false,
        },
        status: {
            label: t('crm.bookings.filters.status'),
            description: t('crm.bookings.filters.statusDesc'),
            group: tGroup('status'),
            icon: CircleDot,
            options: BOOKING_STATUS_VALUES.map((value) => ({ value, label: t(`crm.bookings.status.${value}`) })),
            multiple: false,
        },
    } as const;
}

/** The toolbar's filters, with the active schedules as the schedule filter's options. */
export function buildCrmBookingFilters(t: T, tGroup: TGroup, schedules: ReadonlyArray<{ id: string; label: string }>) {
    return createTypedFilterDefs()(bookingFilterDefsInput(t, tGroup, schedules)).filters;
}
