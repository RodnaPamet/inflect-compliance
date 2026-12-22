/**
 * Calendar sync's metrics (Islestone module A18a, A18b; Islestone's
 * `calendar.sync.outcome` and `calendar.sync.inbound`, sub-phases 3.3b and 3.3c,
 * same licensor): how each run and teardown of a connection ended, and what
 * became of each day a member moved in their calendar, by provider. No workspace or person id is an
 * attribute. Server-only.
 */
import { metrics } from '@opentelemetry/api';
import type { CalendarProvider } from '@prisma/client';

export type CalendarSyncOutcome = 'pushed' | 'nothing' | 'revoked' | 'throttled' | 'failed' | 'calendar_removed' | 'torn_down';

let outcomes: ReturnType<ReturnType<typeof metrics.getMeter>['createCounter']> | undefined;

/** Count one run or teardown. Never throws. */
export function recordCalendarSyncOutcome(attrs: { provider: CalendarProvider; outcome: CalendarSyncOutcome }): void {
    try {
        outcomes ??= metrics.getMeter('inflect-compliance').createCounter('pm.calendar_sync.outcome', {
            description: "One connection's calendar sync run or teardown, by outcome",
            unit: '1',
        });
        outcomes.add(1, { provider: attrs.provider, outcome: attrs.outcome });
    } catch {
        // A metric never fails the run it describes.
    }
}

/** What became of a day a member moved: applied, refused, too late (Islestone's date had changed), or a milestone's put back. */
export type CalendarSyncInbound = 'applied' | 'refused' | 'stale' | 'milestone_reverted';

let inbound: typeof outcomes;

/** Count one moved day. Never throws. */
export function recordCalendarSyncInbound(attrs: { provider: CalendarProvider; outcome: CalendarSyncInbound }): void {
    try {
        inbound ??= metrics.getMeter('inflect-compliance').createCounter('pm.calendar_sync.inbound', {
            description: 'Days members moved in their calendars, by outcome',
            unit: '1',
        });
        inbound.add(1, { provider: attrs.provider, outcome: attrs.outcome });
    } catch {
        // A metric never fails the run it describes.
    }
}
