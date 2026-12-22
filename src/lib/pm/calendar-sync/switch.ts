/**
 * Calendar sync's deployment switch (Islestone module A18a; Islestone's
 * `src/lib/calendar-sync/switch.ts`, sub-phase 3.3b, same licensor; its owner
 * decision 234).
 *
 *   PM_CALENDAR_SYNC=1   open
 *   anything else        closed, everywhere
 *
 * Islestone opens it outside production when unset; here nothing reaches a
 * calendar provider unless a deployment says so. Closed, every calendar sync
 * route is a 404, no job does anything, nothing is enqueued after a change and
 * the pages do not show it. Which providers it offers is Platform's question
 * (`calendarClientConfigured`: the sign-in app each reuses). Server-only.
 */
import { env } from '@/env';

export function isPmCalendarSyncOpen(): boolean {
    return env.PM_CALENDAR_SYNC === '1';
}
