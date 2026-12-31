/**
 * What the booking link page decides without rendering (Inflect Business
 * P08.3d): the API path it reads and posts to, the sentence each refusal
 * reads as, the badge tone of each status, and what a link's act was.
 *
 * Pure, so a unit test holds the refusal list to the server's own codes.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { PublicBookingActResult, PublicBookingView } from '@/app-layer/usecases/crm/booking-public';

export type BookingLinkView = PublicBookingView;
export type BookingLinkActResult = PublicBookingActResult;
export type BookingLinkPurpose = BookingLinkView['purpose'];
export type BookingLinkStatus = BookingLinkView['booking']['status'];

/** The link's API: the token is the whole address, a week of slots the only query. */
export function bookingLinkApiPath(token: string, fromDate: string | null): string {
    const base = `/api/crm-booking/${encodeURIComponent(token)}`;
    return fromDate ? `${base}?fromDate=${encodeURIComponent(fromDate)}` : base;
}

/** The refusals the link's API gives by name; each has its own sentence. */
export const BOOKING_LINK_REFUSALS = [
    'CRM_BOOKING_HOLD_EXPIRED',
    'CRM_BOOKING_LINK_CLOSED',
    'CRM_BOOKING_SLOT_TAKEN',
    'CRM_BOOKING_SLOT_NOT_OFFERED',
    'CRM_BOOKING_CALENDAR_NOT_FRESH',
    'CRM_BOOKING_CALENDAR_CONFLICT',
    'CRM_BOOKING_START_INVALID',
    'CRM_BOOKING_START_NOT_TAKEN',
    'CRM_BOOKING_LINK_NOT_FOUND',
] as const;
export type BookingLinkRefusal = (typeof BOOKING_LINK_REFUSALS)[number];

/**
 * The message key (under `refusal.`) a failed act reads as. The server's own
 * sentence is English and is never shown: the page is in the workspace's
 * language.
 */
export function refusalKeyOf(result: { status: number; reason: string | null }): BookingLinkRefusal | 'tooMany' | 'other' {
    if (result.status === 429) return 'tooMany';
    const reason = result.reason;
    return reason && (BOOKING_LINK_REFUSALS as readonly string[]).includes(reason) ? (reason as BookingLinkRefusal) : 'other';
}

/** Refusals after which the booking, or the times offered, are not what the page shows: it reads them again. */
export function refusalMovesTheBooking(key: ReturnType<typeof refusalKeyOf>): boolean {
    return key !== 'tooMany' && key !== 'other' && key !== 'CRM_BOOKING_START_INVALID';
}

export const BOOKING_LINK_STATUS_VARIANT: Record<BookingLinkStatus, StatusBadgeVariant> = {
    HELD: 'info',
    CONFIRMED: 'success',
    EXPIRED: 'neutral',
    CANCELLED: 'neutral',
    RESCHEDULED: 'neutral',
    ATTENDED: 'success',
    NO_SHOW: 'warning',
};

/** Whether the link can still do anything. */
export function linkCanAct(view: BookingLinkView): boolean {
    return view.can.confirm || view.can.reschedule || view.can.cancel;
}

/** A link to move a meeting that still stands but can no longer be moved online: its schedule stopped, or its host is gone. */
export function cannotMove(view: BookingLinkView): boolean {
    return view.purpose === 'RESCHEDULE' && !view.linkUsed && view.upcoming && !view.can.reschedule;
}
