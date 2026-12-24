/**
 * The PM module's burn-up (Islestone module A6b; Islestone's
 * `domain/burn-up.ts`, same licensor; its owner decisions 65 and 66, ADR 0006
 * "Burn-up"): a cycle's scope, started and completed items, one point per
 * day, computed from `WorkItemTransition` rows. Pure: no database and no clock.
 *
 * Each transition is the item's picture right after a change (the trigger
 * `pm.work_item_transition_record` writes one after every insert and every
 * change of state, cycle, project or deletion), so an item's state at an
 * instant is its latest transition at or before that instant, ties broken by
 * the row's sequence id.
 *
 * Counted, at the end of each day in `tz` (the cycle's team's working
 * calendar's zone since A22a; "now" for today):
 *   scope      in the cycle, not deleted, not CANCELLED;
 *   started    in scope and STARTED or DONE;
 *   completed  in scope and DONE.
 * By default items are counted. `measure` (A19a; Islestone's decision 259)
 * sums the same pictures in points or in minutes: each in-scope item adds its
 * estimate in that unit as its latest transition records it, so an estimate
 * changed mid-cycle shows as a change of scope on the day it changed; an
 * in-scope item with none adds nothing and is counted in `unestimated`. The
 * items measure is unchanged. Never a stored series or a synthetic curve.
 *
 * Since A22a the series is one event sweep over the rows (`analytics/flow.ts`,
 * the sweep cumulative flow uses); the per-day scan it replaced is the oracle
 * of its property test (`tests/unit/pm/analytics-flow.test.ts`). A day's end
 * is every row strictly before the next day begins.
 */
import type { WorkflowStateCategory } from '@prisma/client';

import { burnUpOf, flowSweep } from './analytics/flow';
import { addDays, dayKey, daysBetween } from './cycle';
import { toEpochDay } from './schedule/calendar';

export interface TransitionFact {
    workItemId: string;
    cycleId: string | null;
    stateCategory: WorkflowStateCategory;
    deleted: boolean;
    at: Date;
    /** The row's sequence id: the order of two changes at one instant. */
    seq: number;
    /** The estimate the row records (A19a); absent or NULL in rows written before. */
    estimatePoints?: number | null;
    estimateMinutes?: number | null;
}

/** What the burn-up counts (A19a). */
export type BurnUpMeasure = 'items' | 'points' | 'hours';

export interface BurnUpPoint {
    /** `YYYY-MM-DD`. */
    date: string;
    scope: number;
    started: number;
    completed: number;
    /** In-scope items with no estimate in the measure's unit; absent for `items`. */
    unestimated?: number;
}

export interface BurnUpInput {
    cycleId: string;
    startsOn: Date;
    endsOn: Date;
    /** Today's calendar date in `tz`, date-only. */
    today: Date;
    now: Date;
    tz: string;
    transitions: readonly TransitionFact[];
    /** Items (the default), points, or hours as minutes (A19a). */
    measure?: BurnUpMeasure;
}

export { startOfDayInTz } from './analytics/zone';

/**
 * The burn-up series: one point per day from `startsOn` to the earlier of
 * `endsOn` and `today`. An upcoming cycle has no points.
 */
export function burnUp(input: BurnUpInput): BurnUpPoint[] {
    const lastDay = input.today.getTime() < input.endsOn.getTime() ? input.today : input.endsOn;
    const days = daysBetween(input.startsOn, lastDay);
    if (days < 0) return [];
    const measure = input.measure ?? 'items';
    // An item's project and team are irrelevant to a cycle's scope.
    const flow = flowSweep({
        fromDay: toEpochDay(input.startsOn),
        toDay: toEpochDay(lastDay),
        now: input.now,
        timeZone: input.tz,
        facts: input.transitions.map((t) => ({ ...t, projectId: '', teamId: '' })),
        inScope: (row) => row.cycleId === input.cycleId,
        doneSince: null,
        measure,
    });
    return flow.map((day) => {
        const { scope, started, completed } = burnUpOf(day);
        const date = dayKey(addDays(input.startsOn, day.day - toEpochDay(input.startsOn)));
        return measure === 'items' ? { date, scope, started, completed } : { date, scope, started, completed, unestimated: day.unestimated };
    });
}
