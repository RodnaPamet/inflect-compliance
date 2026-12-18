/**
 * How a CRM booking is shown, on the team's pages and on the customer's
 * (Inflect Business P08.3c, P08.3d): a booking's time on its host's clock,
 * the offered starts grouped by their local day, a local day moved by whole
 * days, and the address a customer link opens at.
 *
 * Pure and client-safe: both surfaces import it, and neither imports the
 * other's route folder.
 */
import { wallClockOf } from './booking-slots';

const DAY_MS = 86_400_000;

/** The path a customer link opens at: the page beside the link's public API. */
export const CRM_BOOKING_LINK_PATH = '/crm-booking/';

/** A booking's start and end on its host's wall clock: the day, and `HH:MM–HH:MM`. */
export function bookingWhen(booking: { startsAt: string; endsAt: string; timeZone: string }): { localDate: string; times: string } {
    const start = wallClockOf(new Date(booking.startsAt), booking.timeZone);
    const end = wallClockOf(new Date(booking.endsAt), booking.timeZone);
    return { localDate: start.localDate, times: `${start.localTime}–${end.localTime}` };
}

/** The slots of a listing by their local day, in order. */
export function slotsByDay<S extends { localDate: string }>(slots: readonly S[]): Array<{ localDate: string; slots: S[] }> {
    const out: Array<{ localDate: string; slots: S[] }> = [];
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

/** The address a customer opens a link at. */
export function customerLinkUrl(origin: string, token: string): string {
    return `${origin}${CRM_BOOKING_LINK_PATH}${token}`;
}
