/**
 * The risk signals of a project's status (Islestone module 7.4a; its roadmap
 * 7.4: "ageing items, blocked chains on the critical path, scope growth,
 * over-allocation"). Each only compares figures another module worked out: the
 * cycle times and ages of the Analytics page (`usecases/pm/analytics.ts`), the
 * critical path the project's timeline draws (`schedule/engine.ts`) and the
 * weeks of the Workload page. Nothing is measured here. Pure.
 */
import { FORECAST_MIN_COMPLETIONS } from '../forecast/simulate';
import type { ItemSchedule, ScheduleResult } from '../schedule/types';

/**
 * The fewest finished items a team's 85th percentile is judged by: what the
 * module's forecast asks before it names a date.
 */
export const LONG_STARTED_MIN_MEASURED = FORECAST_MIN_COMPLETIONS;

/** The team's own limit, or null when it has finished too little to judge by. */
export function longStartedLimit(cycleTime: { count: number; p85: number | null }): number | null {
    return cycleTime.count >= LONG_STARTED_MIN_MEASURED ? cycleTime.p85 : null;
}

/** The items started for longer than `limit`, the longest first. An item exactly at it is not over it. */
export function longStarted<T extends { age: number }>(ages: readonly T[], limit: number | null): T[] {
    return limit === null ? [] : ages.filter((a) => a.age > limit).sort((a, b) => b.age - a.age);
}

export interface CriticalBlocker {
    id: string;
    lateDays: number;
    /** The items on the critical path that cannot start before it is finished. */
    holdsUp: string[];
}

/**
 * The open items others wait for along the critical path, the first to be
 * finished first. The engine names the path's links itself (`criticalEdges`):
 * both ends open or started, with no gap between them, so an item it blocks
 * elsewhere, with room to spare, raises nothing. Null when none of the
 * project's open items (`openIds`) has a date: every chain would be critical,
 * and the timeline asks for dates then instead of drawing a path.
 */
export function criticalBlockers(schedule: Extract<ScheduleResult, { ok: true }>, openIds: ReadonlySet<string>): CriticalBlocker[] | null {
    if (!schedule.items.some((i) => openIds.has(i.id) && !i.summary && !i.unscheduled)) return null;
    const items = new Map<string, ItemSchedule>(schedule.items.map((i) => [i.id, i]));
    const holdsUp = new Map<string, string[]>();
    for (const e of schedule.criticalEdges) {
        const held = holdsUp.get(e.from);
        if (held) held.push(e.to);
        else holdsUp.set(e.from, [e.to]);
    }
    const finish = (id: string) => items.get(id)!.earliestFinish;
    return [...holdsUp]
        .map(([id, held]) => ({ id, lateDays: items.get(id)!.lateDays, holdsUp: held }))
        .sort((a, b) => finish(a.id) - finish(b.id) || (a.id < b.id ? -1 : 1));
}

/** More work was added in the period than was finished in it. */
export const scopeGrew = (added: number, done: number): boolean => added > done;

/** The weeks a person is over capacity, from the Workload page's own figures. */
export function weeksOver(weeks: readonly string[], over: readonly number[]): Array<{ week: string; overMinutes: number }> {
    return weeks.flatMap((week, i) => ((over[i] ?? 0) > 0 ? [{ week, overMinutes: over[i]! }] : []));
}
