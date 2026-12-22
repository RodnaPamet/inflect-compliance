/**
 * The PM module's burn-up (Islestone module A6b; Islestone's
 * `domain/burn-up.ts`, same licensor, in its 2.5a form: the per-day scan that
 * its 3.6a event sweep replaced and keeps as its oracle; its owner decisions
 * 65 and 66, ADR 0006 "Burn-up"): a cycle's scope, started and completed
 * items, one point per day, computed from `WorkItemTransition` rows. Pure: no
 * database and no clock.
 *
 * Each transition is the item's picture right after a change (the trigger
 * `pm.work_item_transition_record` writes one after every insert and every
 * change of state, cycle, project or deletion), so an item's state at an
 * instant is its latest transition at or before that instant, ties broken by
 * the row's sequence id.
 *
 * Counted, at the end of each day in `tz` ("now" for today):
 *   scope      in the cycle, not deleted, not CANCELLED;
 *   started    in scope and STARTED or DONE;
 *   completed  in scope and DONE.
 * By default items are counted. `measure` (A19a; Islestone's decision 259)
 * sums the same pictures in points or in minutes: each in-scope item adds its
 * estimate in that unit as its latest transition records it, so an estimate
 * changed mid-cycle shows as a change of scope on the day it changed; an
 * in-scope item with none adds nothing and is counted in `unestimated`. The
 * items measure is unchanged. Never a stored series or a synthetic curve.
 */
import type { WorkflowStateCategory } from '@prisma/client';

import { addDays, dayKey, daysBetween } from './cycle';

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

/** The offset of `tz` from UTC at the instant `at`, in milliseconds. */
function zoneOffsetMs(at: Date, tz: string): number {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
    }).formatToParts(at);
    const n = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
    const asUtc = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
    return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** The instant the calendar date `day` (date-only) begins in `tz`. */
export function startOfDayInTz(day: Date, tz: string): Date {
    const guess = day.getTime();
    const first = guess - zoneOffsetMs(new Date(guess), tz);
    // A second pass settles a day whose start falls across an offset change.
    return new Date(guess - zoneOffsetMs(new Date(first), tz));
}

/** Later of two rows of one item: by time, then sequence id. */
function later(a: TransitionFact, b: TransitionFact): boolean {
    return a.at.getTime() !== b.at.getTime() ? a.at.getTime() > b.at.getTime() : a.seq > b.seq;
}

/**
 * The burn-up series: one point per day from `startsOn` to the earlier of
 * `endsOn` and `today`. An upcoming cycle has no points.
 */
export function burnUp(input: BurnUpInput): BurnUpPoint[] {
    const lastDay = input.today.getTime() < input.endsOn.getTime() ? input.today : input.endsOn;
    const days = daysBetween(input.startsOn, lastDay);
    if (days < 0) return [];
    const measure = input.measure ?? 'items';
    const weightOf = (row: TransitionFact): number | null =>
        measure === 'items' ? 1 : ((measure === 'points' ? row.estimatePoints : row.estimateMinutes) ?? null);
    // The rows in time order, so each day's pictures are a prefix of them.
    const rows = [...input.transitions].sort((a, b) => (later(a, b) ? 1 : later(b, a) ? -1 : 0));
    const latest = new Map<string, TransitionFact>();
    const points: BurnUpPoint[] = [];
    let next = 0;
    for (let i = 0; i <= days; i++) {
        const day = addDays(input.startsOn, i);
        const isToday = day.getTime() === input.today.getTime();
        // The end of the day: every row strictly before the next day begins; today, every row up to now.
        const end = isToday ? input.now.getTime() : startOfDayInTz(addDays(day, 1), input.tz).getTime() - 1;
        while (next < rows.length && rows[next]!.at.getTime() <= end) {
            const row = rows[next]!;
            latest.set(row.workItemId, row);
            next += 1;
        }
        let scope = 0;
        let started = 0;
        let completed = 0;
        let unestimated = 0;
        for (const row of latest.values()) {
            if (row.cycleId !== input.cycleId || row.deleted || row.stateCategory === 'CANCELLED') continue;
            const weight = weightOf(row);
            if (weight === null) {
                unestimated += 1;
                continue;
            }
            scope += weight;
            if (row.stateCategory === 'STARTED' || row.stateCategory === 'DONE') started += weight;
            if (row.stateCategory === 'DONE') completed += weight;
        }
        points.push({ date: dayKey(day), scope, started, completed, ...(measure === 'items' ? {} : { unestimated }) });
    }
    return points;
}
