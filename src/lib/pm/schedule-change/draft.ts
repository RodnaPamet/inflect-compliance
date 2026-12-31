/**
 * A change of a project's dates, worked out over its timeline (Islestone module
 * 7.5b): a timeline read and the named constraints in, the whole proposal out.
 * Pure. Every date in it is one the schedule engine computed: the solver
 * (`domain/pm/schedule/solve.ts`) asks it for the new dates, and the ends of the
 * milestones and of the project are the engine's over the timeline as it is and
 * over the same timeline with the new dates in it, so they are the days the
 * timeline page shows before and after.
 */
import { fromEpochDay, toEpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import { solveSchedule, type ConstraintHold, type ConstraintKind, type MoveCause, type ScheduleMove } from '@/app-layer/domain/pm/schedule/solve';
import { itemTree } from '@/app-layer/domain/pm/schedule/tree';
import { computeTimelineSchedule, scheduleInputOf, scheduleStatusOf, scopeFinishOf, withRowDates, type TimelineData, type TimelineRow } from '@/lib/pm/work-items/timeline';

import { SCHEDULE_CHANGE_LIMITS, type ChangedItem, type ScheduleChange, type StayReason } from './types';

export interface AskedConstraint {
    id: string;
    kind: ConstraintKind;
    /** Null for `FIXED`. */
    date: string | null;
}

/** What the timeline does not say about its rows. */
export interface ScheduleGround {
    projectId: string;
    /** Items whose type hides a date they carry: nobody could read or write it. */
    hiddenDates: ReadonlySet<string>;
    /** Items an open one blocks, them or a parent of theirs, that the proposer may not see. */
    unseenBlockers: ReadonlySet<string>;
}

/** Why an open or started item's dates are not this change's to move; null when they are, or when it is a parent, which has its dates from its sub-items. */
export function staysBecause(row: TimelineRow, ground: ScheduleGround): StayReason | null {
    if (row.projectId !== ground.projectId) return 'OTHER_PROJECT';
    if (scheduleStatusOf(row.stateCategory) === 'started') return 'STARTED';
    if (row.startDate === null && row.dueDate === null) return 'NO_DATES';
    if (row.startDate !== null && row.dueDate !== null && row.startDate > row.dueDate) return 'REVERSED';
    if (ground.hiddenDates.has(row.id)) return 'HIDDEN_DATES';
    return ground.unseenBlockers.has(row.id) ? 'UNSEEN_BLOCKER' : null;
}

export type DraftedChange =
    | { ok: true; change: ScheduleChange }
    /** `keys`: the items that block each other in a loop. */
    | { ok: false; error: 'CYCLE'; keys: string[] }
    | { ok: false; error: 'TOO_LARGE' }
    /** `by`: how many of them each constraint moves, the most first. */
    | { ok: false; error: 'TOO_MANY_MOVES'; count: number; by: Array<{ constraint: number; count: number }> }
    /** Nothing would move; `unmet` still says which constraints cannot be met. */
    | { ok: false; error: 'NOTHING_MOVES'; unmet: ScheduleChange['unmet'] };

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const dateOf = (day: number | null): string | null => (day === null ? null : fromEpochDay(day));

/** How many items each constraint moves, an item that waits for a moved one counted to the constraint that moved that one. */
function movedBy(moves: readonly ScheduleMove[]): Array<{ constraint: number; count: number }> {
    const causes = new Map(moves.map((m) => [m.id, m.cause]));
    const counts = new Map<number, number>();
    for (const { cause } of moves) {
        let at: MoveCause | undefined = cause;
        // Along what waits for what, which the engine found to have no loop.
        while (at?.kind === 'AFTER') at = causes.get(at.id);
        if (at) counts.set(at.constraint, (counts.get(at.constraint) ?? 0) + 1);
    }
    return [...counts].map(([constraint, count]) => ({ constraint, count })).sort((a, b) => b.count - a.count || a.constraint - b.constraint);
}

export function draftScheduleChange(timeline: TimelineData, asked: readonly AskedConstraint[], ground: ScheduleGround): DraftedChange {
    const schedule = scheduleInputOf(timeline);
    const rows = new Map(timeline.rows.map((r) => [r.id, r]));
    const parents = itemTree(schedule.items).children;
    const answer = solveSchedule({
        schedule,
        constraints: asked.map((c) => ({ ...c, date: c.date === null ? null : toEpochDay(c.date) })),
        movable: new Set(schedule.items.filter((i) => i.status === 'open' && !parents.has(i.id) && staysBecause(rows.get(i.id)!, ground) === null).map((i) => i.id)),
    });
    if (!answer.ok) return answer.error === 'CYCLE' ? { ok: false, error: answer.error, keys: answer.cycle.map((id) => rows.get(id)!.key) } : answer;

    const itemOf = (id: string): ChangedItem => {
        const { key, title } = rows.get(id)!;
        return { id, key, title };
    };
    /** Every item a date or a sentence here rests on. */
    const read = new Set(asked.map((c) => c.id));
    const restingOn = (id: string): ChangedItem => {
        read.add(id);
        return itemOf(id);
    };
    const causeOf = (cause: MoveCause) => (cause.kind === 'AFTER' ? { kind: cause.kind, workItem: restingOn(cause.id) } : cause);
    const holdOf = (hold: ConstraintHold) => (hold.kind === 'CONSTRAINT' ? hold : { kind: hold.kind, workItem: restingOn(hold.id) });

    const unmet = answer.unmet.map((u) => ({ constraint: u.constraint, workItem: restingOn(u.id), day: fromEpochDay(u.day), hold: holdOf(u.hold) }));
    if (answer.moves.length === 0) return { ok: false, error: 'NOTHING_MOVES', unmet };
    if (answer.moves.length > SCHEDULE_CHANGE_LIMITS.moves) return { ok: false, error: 'TOO_MANY_MOVES', count: answer.moves.length, by: movedBy(answer.moves) };

    const moves = answer.moves
        .map(({ id, to, cause }) => {
            const { version, startDate, dueDate } = rows.get(id)!;
            return { workItem: itemOf(id), version, from: { startDate, dueDate }, to: { startDate: dateOf(to.startDate), dueDate: dateOf(to.dueDate) }, because: causeOf(cause) };
        })
        // As the work will run.
        .sort((a, b) => byText((a.to.startDate ?? a.to.dueDate)!, (b.to.startDate ?? b.to.dueDate)!) || byText(a.workItem.key, b.workItem.key));

    const staying = [
        ...answer.stays.map((id) => ({ workItem: itemOf(id), why: staysBecause(rows.get(id)!, ground) ?? ('NO_DATES' as const) })),
        ...answer.outgrown.map((id) => ({ workItem: itemOf(id), why: 'PARENT' as const })),
    ].sort((a, b) => byText(a.workItem.key, b.workItem.key));

    const after = withRowDates(timeline, moves.map((m) => ({ id: m.workItem.id, ...m.to })));
    const [was, is] = [timeline, after].map((data) => {
        const result = computeTimelineSchedule(data);
        // The relations are as the solver's own runs had them.
        if (!result.ok) throw new Error(`draftScheduleChange: the engine refused a change of dates (${result.error})`);
        return (milestoneId?: string) => scopeFinishOf(data, result.items, milestoneId);
    }) as [(milestoneId?: string) => string | null, (milestoneId?: string) => string | null];

    for (const m of moves) read.delete(m.workItem.id);
    return {
        ok: true,
        change: {
            project: { id: ground.projectId, name: timeline.projects.find((p) => p.id === ground.projectId)!.name },
            asOf: timeline.asOf,
            constraints: asked.map((c) => ({ workItem: itemOf(c.id), kind: c.kind, date: c.date })),
            moves,
            unmet,
            stays: { items: staying.slice(0, SCHEDULE_CHANGE_LIMITS.stays), more: Math.max(0, staying.length - SCHEDULE_CHANGE_LIMITS.stays) },
            milestones: timeline.milestones
                .filter((m) => m.projectId === ground.projectId)
                .map(({ id, name, dueDate }) => ({ id, name, dueDate, before: was(id), after: is(id) }))
                .filter((m) => m.before !== m.after)
                .slice(0, SCHEDULE_CHANGE_LIMITS.milestones),
            finish: { dueDate: timeline.projects.find((p) => p.id === ground.projectId)!.dueDate, before: was(), after: is() },
            restsOn: [...read].sort(byText).map((id) => ({ id, version: rows.get(id)!.version })),
        },
    };
}
