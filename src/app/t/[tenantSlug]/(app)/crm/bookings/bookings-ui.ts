/**
 * What CRM's bookings screens share (Inflect Business P08.3c): the shapes the
 * booking routes answer (dates as ISO strings), the list's view and filters
 * read the same way on the server and in the browser, each status's badge
 * tone, a booking's time in its host's zone, and one command id per hold.
 *
 * Pure, so the server page and the client islands import the same shapes.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { CrmBookingScheduleView, CrmBookingSlotJson } from '@/app-layer/usecases/crm/booking-schedules';
import type { CrmBookingView } from '@/app-layer/usecases/crm/bookings';
import type { Wire } from '@/lib/crm/accounting/screens';
import { wallClockOf } from '@/lib/crm/booking-slots';

export type BookingWire = Wire<CrmBookingView>;
export type BookingScheduleWire = Wire<CrmBookingScheduleView>;
export type BookingSlotWire = CrmBookingSlotJson;

/** The server's statuses, spelled out; a unit test holds them to the request schema's. */
export const BOOKING_STATUS_VALUES = ['HELD', 'CONFIRMED', 'EXPIRED', 'CANCELLED', 'RESCHEDULED', 'ATTENDED', 'NO_SHOW'] as const;
export type BookingStatusValue = (typeof BOOKING_STATUS_VALUES)[number];
/** The server's cancel reasons and outcomes, spelled out; a unit test holds them equal. */
export const BOOKING_CANCEL_REASONS = ['CUSTOMER_REQUEST', 'SELLER_REQUEST', 'HOST_UNAVAILABLE', 'CALENDAR_CONFLICT', 'OTHER'] as const;
export type BookingCancelReason = (typeof BOOKING_CANCEL_REASONS)[number];
export const BOOKING_OUTCOMES = ['ATTENDED', 'NO_SHOW'] as const;
export type BookingOutcome = (typeof BOOKING_OUTCOMES)[number];

export const BOOKING_STATUS_VARIANT: Record<BookingStatusValue, StatusBadgeVariant> = {
    HELD: 'info',
    CONFIRMED: 'success',
    EXPIRED: 'neutral',
    CANCELLED: 'neutral',
    RESCHEDULED: 'neutral',
    ATTENDED: 'success',
    NO_SHOW: 'warning',
};

/**
 * The list's views: what is coming (from yesterday on), the coming bookings
 * the calendar now disagrees with, and the thirty days before today.
 */
export const BOOKING_VIEWS = ['upcoming', 'conflicts', 'past'] as const;
export type BookingView = (typeof BOOKING_VIEWS)[number];

export function bookingViewOf(raw: string | null | undefined): BookingView {
    return (BOOKING_VIEWS as readonly string[]).includes(raw ?? '') ? (raw as BookingView) : 'upcoming';
}

const RECORD_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function bookingRecordIdOf(raw: string | null | undefined): string | null {
    return raw && RECORD_ID.test(raw) ? raw : null;
}

export function bookingStatusOf(raw: string | null | undefined): BookingStatusValue | null {
    return (BOOKING_STATUS_VALUES as readonly string[]).includes(raw ?? '') ? (raw as BookingStatusValue) : null;
}

export interface BookingListQuery {
    view: BookingView;
    scheduleId: string | null;
    status: BookingStatusValue | null;
}

const DAY_MS = 86_400_000;

/** UTC midnight of the day `now` falls on, so the server and the browser name the same range all day. */
function dayStart(now: Date): Date {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/** The list API path for a view and its filters. */
export function bookingListPath(query: BookingListQuery, now: Date): string {
    const params = new URLSearchParams();
    if (query.view === 'past') {
        const today = dayStart(now);
        params.set('from', new Date(today.getTime() - 30 * DAY_MS).toISOString());
        params.set('to', today.toISOString());
    }
    if (query.view === 'conflicts') params.set('conflictsOnly', 'true');
    if (query.scheduleId) params.set('scheduleId', query.scheduleId);
    if (query.status) params.set('status', query.status);
    const q = params.toString();
    return q ? `/crm/bookings?${q}` : '/crm/bookings';
}

export const BOOKING_SCHEDULES_PATH = '/crm/booking-schedules';

export function bookingPath(bookingId: string, action?: 'cancel' | 'outcome' | 'links'): string {
    return `/crm/bookings/${encodeURIComponent(bookingId)}${action ? `/${action}` : ''}`;
}

export function bookingSlotsPath(scheduleId: string, fromDate: string, days: number): string {
    return `${BOOKING_SCHEDULES_PATH}/${encodeURIComponent(scheduleId)}/slots?fromDate=${encodeURIComponent(fromDate)}&days=${days}`;
}

/** A booking's start and end on its host's wall clock: the day, and `HH:MM–HH:MM`. */
export function bookingWhen(booking: Pick<BookingWire, 'startsAt' | 'endsAt' | 'timeZone'>): { localDate: string; times: string } {
    const start = wallClockOf(new Date(booking.startsAt), booking.timeZone);
    const end = wallClockOf(new Date(booking.endsAt), booking.timeZone);
    return { localDate: start.localDate, times: `${start.localTime}–${end.localTime}` };
}

/** The slots of a listing by their local day, in order. */
export function slotsByDay(slots: readonly BookingSlotWire[]): Array<{ localDate: string; slots: BookingSlotWire[] }> {
    const out: Array<{ localDate: string; slots: BookingSlotWire[] }> = [];
    for (const slot of slots) {
        const last = out[out.length - 1];
        if (last && last.localDate === slot.localDate) last.slots.push(slot);
        else out.push({ localDate: slot.localDate, slots: [slot] });
    }
    return out;
}

/** A local day `YYYY-MM-DD` moved by whole days (calendar arithmetic, no zone). */
export function shiftLocalDate(localDate: string, days: number): string {
    const [y, m, d] = localDate.split('-').map(Number);
    const moved = new Date(Date.UTC(y, m - 1, d) + days * DAY_MS);
    return moved.toISOString().slice(0, 10);
}

/** The days one listing of slots covers in the book dialog. */
export const SLOT_LISTING_DAYS = 7;

/** One command id per hold the person asks for: kept while the same hold is retried. */
export function newBookingCommandId(): string {
    const c = globalThis.crypto;
    if (c && typeof c.randomUUID === 'function') return `bk-${c.randomUUID()}`;
    const bytes = new Uint8Array(16);
    c.getRandomValues(bytes);
    return `bk-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** The address a customer opens a link at. */
export function customerLinkUrl(origin: string, token: string): string {
    return `${origin}/crm-booking/${token}`;
}
