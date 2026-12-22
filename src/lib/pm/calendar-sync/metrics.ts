/**
 * Calendar sync's metric (Islestone module A18a; Islestone's
 * `calendar.sync.outcome`, sub-phase 3.3b, same licensor): how each run and
 * teardown of a connection ended, by provider. No workspace or person id is an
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
