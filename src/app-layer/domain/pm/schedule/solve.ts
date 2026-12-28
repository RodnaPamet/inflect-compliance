/**
 * The PM module's schedule: new dates out of what somebody asks for (roadmap
 * 7.5b). An agent, or the assistant, names constraints and no date of an item:
 * this one stays (`FIXED`), this one not before a day, this one finished by a
 * day. Every day in the answer is one `computeSchedule` computed; what is done
 * here is only to hand the engine other planned dates and to read back what it
 * says. Pure and client-safe, like the engine: no clock, no database, no model.
 *
 * **What moves.**
 *
 *   - **Later**, because of `NOT_BEFORE`: the item itself, then whatever waits
 *     for an item that moved and would now start before that one ends. Room
 *     between two items is used up first.
 *   - **Earlier**, because of `FINISH_BY`, or so that a `FIXED` item can hold:
 *     the item itself, then what it waits for, each no further than the engine's
 *     latest dates ask (its backward pass, with these days as the only
 *     deadlines). Never before today, and never before a day somebody asked for.
 *   - Nothing else. An item keeps its length in working days, and one that was
 *     late before and has nothing to do with the change is left as it is.
 *
 * **What cannot be met** is said and not hidden: the constraint, the day the
 * engine has instead, and what holds it there, read from the engine's own rules
 * (`why.ts`). The rest is then solved for the nearest day that can be reached, so
 * nothing is pulled further than helps.
 *
 * **A constraint on a parent** holds each of its sub-items, as a blocks relation
 * of a parent does (decision 186).
 *
 * **An item with a due date alone** is read as the one working day it is due on,
 * the day by which the engine finds its conflicts, and not as work that could be
 * done today: otherwise an item that waits for it would be laid before it.
 */
import { addWorkingDays, compileCalendar, nextWorkingDay, previousWorkingDay, workingDaysInclusive, type CompiledCalendar, type EpochDay } from './calendar';
import { computeSchedule } from './engine';
import type { PlannedDates } from './span';
import { itemTree, leafNeighbours } from './tree';
import type { ItemSchedule, ScheduleInput, ScheduleItem, ScheduleResult } from './types';
import { readSchedule } from './why';

export const CONSTRAINT_KINDS = ['FIXED', 'NOT_BEFORE', 'FINISH_BY'] as const;
export type ConstraintKind = (typeof CONSTRAINT_KINDS)[number];

export interface ScheduleConstraint {
    /** An item of the input; a parent stands for its sub-items. */
    id: string;
    kind: ConstraintKind;
    /** NULL for `FIXED`, which keeps the dates the item has. */
    date: EpochDay | null;
}

export interface SolveInput {
    schedule: ScheduleInput;
    constraints: readonly ScheduleConstraint[];
    /** The items whose dates the caller could write. Any other stands where it is. */
    movable: ReadonlySet<string>;
}

/** Why an item moves. `constraint` is a position in the constraints as they were given. */
export type MoveCause =
    /** What was asked for it, or for a parent of it. */
    | { kind: 'CONSTRAINT'; constraint: number }
    /** It waits for this one, and can start no earlier. */
    | { kind: 'AFTER'; id: string }
    /** Earlier, so that what was asked for a later item can be met. */
    | { kind: 'FOR'; constraint: number };

export interface ScheduleMove {
    id: string;
    to: PlannedDates;
    cause: MoveCause;
}

/** What holds a constraint that cannot be met. */
export type ConstraintHold =
    /** There are too few working days from today on, beginning with this item. */
    | { kind: 'TODAY'; id: string }
    /** Another constraint. */
    | { kind: 'CONSTRAINT'; constraint: number }
    /** An item that has started, whose end follows from the day it did. */
    | { kind: 'STARTED'; id: string }
    /** An item whose dates cannot be moved here. */
    | { kind: 'STAYS'; id: string };

export interface UnmetConstraint {
    constraint: number;
    /** The item that misses it: the one named, or the sub-item that misses it most. */
    id: string;
    /** The day the engine has instead: the end for `FINISH_BY`, the start for the other two. */
    day: EpochDay;
    hold: ConstraintHold;
}

export type SolveResult =
    | {
          ok: true;
          /** By id. */
          moves: readonly ScheduleMove[];
          /** In the order of the constraints. */
          unmet: readonly UnmetConstraint[];
          /** Items the change would move and that stay: started, without dates, or not the caller's to move. By id. */
          stays: readonly string[];
          /** Parents whose own dates no longer hold their sub-items, and did before. By id. */
          outgrown: readonly string[];
      }
    /** `cycle`: the items that wait for each other, as the engine names one loop. */
    | { ok: false; error: 'CYCLE'; cycle: readonly string[] }
    | { ok: false; error: 'TOO_LARGE' };

type OkSchedule = Extract<ScheduleResult, { ok: true }>;
/** One run of the engine, and its answer by item. */
interface Placed {
    input: ScheduleInput;
    result: OkSchedule;
    at: ReadonlyMap<string, ItemSchedule>;
}

/** The first round finds what can be reached at all, the second solves for that. The third only guards the loop. */
const MAX_ROUNDS = 3;

const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isReversed = (i: ScheduleItem): boolean => i.plannedStart !== null && i.plannedFinish !== null && i.plannedStart > i.plannedFinish;

/** The first day after it that another may start, as the engine passes it on; null when it holds nothing. */
function releaseOf(status: ScheduleItem['status'], at: ItemSchedule): EpochDay | null {
    if (at.unscheduled && status === 'done') return null;
    return at.durationDays > 0 ? at.earliestFinish + 1 : at.earliestStart;
}

export function solveSchedule({ schedule, constraints, movable }: SolveInput): SolveResult {
    const { asOf } = schedule;
    const calendars = new Map(schedule.calendars.map((c) => [c.id, compileCalendar(c)]));
    const calOf = (i: ScheduleItem): CompiledCalendar => calendars.get(i.calendarId)!;
    const tree = itemTree(schedule.items);
    const near = leafNeighbours(tree, schedule.edges);
    const stored = new Map(schedule.items.map((i) => [i.id, i]));

    // ── The plan as it is read here: a due date alone is the day it is due on ──
    const planned = schedule.items.map((i): ScheduleItem =>
        i.status === 'open' && !tree.children.has(i.id) && i.plannedStart === null && i.plannedFinish !== null ? { ...i, plannedStart: previousWorkingDay(calOf(i), i.plannedFinish) } : i,
    );
    const plan = new Map(planned.map((i) => [i.id, i]));
    /** The working day an open item with dates is planned to start on; null for any other. */
    const plannedOn = (id: string): EpochDay | null => {
        const i = plan.get(id)!;
        if (i.status !== 'open' || tree.children.has(id) || (i.plannedStart === null && i.plannedFinish === null)) return null;
        return isReversed(i) ? previousWorkingDay(calOf(i), i.plannedFinish!) : nextWorkingDay(calOf(i), i.plannedStart!);
    };

    // ── What was asked, by the items it holds ──
    const fixed = new Map<string, number>();
    const notBefore = new Map<string, { day: EpochDay; constraint: number }>();
    const finishBy = new Map<string, { day: EpochDay; constraint: number }>();
    constraints.forEach(({ id, kind, date }, constraint) => {
        for (const leaf of tree.leavesOf(id)) {
            if (kind === 'FIXED') {
                if (plannedOn(leaf) !== null && !fixed.has(leaf)) fixed.set(leaf, constraint);
                continue;
            }
            const day = date!;
            const held = (kind === 'NOT_BEFORE' ? notBefore : finishBy).get(leaf);
            if (kind === 'NOT_BEFORE' && (!held || day > held.day)) notBefore.set(leaf, { day, constraint });
            if (kind === 'FINISH_BY' && (!held || day < held.day)) finishBy.set(leaf, { day, constraint });
        }
    });
    const canMove = (id: string): boolean => movable.has(id) && !fixed.has(id) && plannedOn(id) !== null && !isReversed(plan.get(id)!);
    /** The last day of each item that must end by one, and the constraint that says so. A fixed item must, so that what it waits for makes room. */
    const deadlines = new Map<string, { day: EpochDay; constraint: number }>();
    for (const [id, asked] of finishBy) if (plan.get(id)!.status === 'started' || plannedOn(id) !== null) deadlines.set(id, asked);
    for (const [id, constraint] of fixed) {
        const day = plan.get(id)!.plannedFinish ?? plannedOn(id)!;
        const asked = deadlines.get(id);
        if (!asked || day < asked.day) deadlines.set(id, { day, constraint });
    }

    // ── The engine, over planned dates of ours and with these deadlines alone ──
    const place = (items: readonly ScheduleItem[], due: ReadonlyMap<string, EpochDay>): Placed | Extract<ScheduleResult, { ok: false }> => {
        const input = { ...schedule, items: items.map((i) => ({ ...i, milestoneDue: due.get(i.id) ?? null, projectDue: null })) };
        const result = computeSchedule(input);
        return result.ok ? { input, result, at: new Map(result.items.map((i) => [i.id, i])) } : result;
    };
    const again = (items: readonly ScheduleItem[], due: ReadonlyMap<string, EpochDay>): Placed => {
        const placed = place(items, due);
        // The relations are as they were, so the engine that ordered them once does again.
        if (!('at' in placed)) throw new Error(`solveSchedule: the engine refused a change of dates (${placed.error})`);
        return placed;
    };
    /** The item as if it were planned from `day` on, as long as it is. */
    const from = (i: ScheduleItem, day: EpochDay): ScheduleItem => {
        const cal = calOf(i);
        if (i.plannedFinish === null) return { ...i, plannedStart: day };
        return { ...i, plannedStart: day, plannedFinish: addWorkingDays(cal, day, Math.max(1, workingDaysInclusive(cal, i.plannedStart!, i.plannedFinish)) - 1) };
    };

    const before = place(planned, new Map());
    if (!('at' in before)) return before.error === 'CYCLE' ? before : { ok: false, error: before.error };

    // ── Later: what must not start before a day is planned from it on ──
    const raised = new Set<string>();
    const later = planned.map((i) => {
        const asked = notBefore.get(i.id);
        if (!asked || !canMove(i.id) || nextWorkingDay(calOf(i), asked.day) <= plannedOn(i.id)!) return i;
        raised.add(i.id);
        return from(i, asked.day);
    });

    // ── Earlier: whatever ends after its latest finish is planned from its latest start on ──
    let due = new Map([...deadlines].map(([id, { day }]) => [id, day]));
    let latest = again(later, due);
    let after = latest;
    /** The first round, where everything is pulled as far as was asked: what holds a day that is missed is read here. */
    let tightest = latest;
    for (let round = 1; round <= MAX_ROUNDS; round += 1) {
        latest = round === 1 ? latest : again(later, due);
        const bounds = latest.at;
        after = again(
            later.map((i) => {
                const at = bounds.get(i.id)!;
                if (!canMove(i.id) || at.earliestFinish <= at.latestFinish) return i;
                const day = Math.max(at.latestStart, notBefore.get(i.id)?.day ?? at.latestStart);
                return day < nextWorkingDay(calOf(i), i.plannedStart!) ? from(i, day) : i;
            }),
            due,
        );
        if (round === 1) tightest = after;
        const missed = [...due].filter(([id, day]) => after.at.get(id)!.earliestFinish > day);
        if (missed.length === 0) break;
        due = new Map([...due, ...missed.map(([id]) => [id, after.at.get(id)!.earliestFinish] as const)]);
    }

    // ── What the change reaches ──
    const statusOf = (id: string) => plan.get(id)!.status;
    const release = (id: string) => releaseOf(statusOf(id), after.at.get(id)!);
    const endsLater = (id: string): boolean => {
        const was = releaseOf(statusOf(id), before.at.get(id)!);
        const now = release(id);
        return now !== null && was !== null && now > was;
    };
    const movesLater = (id: string): boolean => canMove(id) && after.at.get(id)!.earliestStart > plannedOn(id)!;
    /** Each item the change reaches from before it, by the item that brought it there; null for where it begins. */
    const reached = new Map<string, string | null>();
    for (const i of planned) {
        if (tree.children.has(i.id) || i.status === 'done') continue;
        // One asked to end by a day whose own dates have passed is planned anew, and not left in the past.
        if (raised.has(i.id) || (finishBy.has(i.id) && movesLater(i.id)) || after.at.get(i.id)!.earliestStart > before.at.get(i.id)!.earliestStart) reached.set(i.id, null);
    }
    const queue = [...reached.keys()];
    while (queue.length > 0) {
        const id = queue.pop()!;
        const day = release(id);
        if (day === null || !(movesLater(id) || endsLater(id))) continue;
        for (const next of near.after(id).keys()) {
            if (reached.has(next) || statusOf(next) === 'done') continue;
            const starts = statusOf(next) === 'started' ? after.at.get(next)!.earliestStart : plannedOn(next);
            if (starts === null || day <= starts) continue;
            reached.set(next, id);
            queue.push(next);
        }
    }

    // ── The moves, each with its cause ──
    const laterBecause = (id: string): MoveCause => {
        const cal = calOf(plan.get(id)!);
        const { earliestStart } = after.at.get(id)!;
        const asked = raised.has(id) ? notBefore.get(id)! : null;
        if (asked && nextWorkingDay(cal, Math.max(asked.day, asOf)) === earliestStart) return { kind: 'CONSTRAINT', constraint: asked.constraint };
        const holding = [...near.before(id).keys()]
            .map((b) => ({ id: b, day: release(b) }))
            .filter((b): b is { id: string; day: EpochDay } => b.day !== null && nextWorkingDay(cal, b.day) === earliestStart)
            .sort((a, b) => Number(reached.has(b.id)) - Number(reached.has(a.id)) || b.day - a.day || byString(a.id, b.id));
        const blocker = holding[0]?.id ?? reached.get(id);
        // Nothing before it: its own dates had passed, and it starts today.
        return blocker ? { kind: 'AFTER', id: blocker } : { kind: 'CONSTRAINT', constraint: deadlines.get(id)!.constraint };
    };
    /** From an item that ends as late as it may, on over the relation that leaves it no room, to the deadline behind it. */
    const earlierBecause = (id: string): MoveCause => {
        for (let at = id; ; ) {
            const cal = calOf(plan.get(at)!);
            const { latestFinish, durationDays } = latest.at.get(at)!;
            const own = due.get(at);
            if (own !== undefined && previousWorkingDay(cal, own) === latestFinish) return { kind: at === id ? 'CONSTRAINT' : 'FOR', constraint: deadlines.get(at)!.constraint };
            const next = [...near.after(at).keys()]
                .filter((s) => statusOf(s) === 'open')
                .map((s) => ({ id: s, day: latest.at.get(s)!.latestStart - (durationDays > 0 ? 1 : 0) }))
                .filter((s) => previousWorkingDay(cal, s.day) === latestFinish)
                .sort((a, b) => a.day - b.day || byString(a.id, b.id))[0];
            if (!next) throw new Error(`solveSchedule: nothing pulls ${id}`);
            at = next.id;
        }
    };
    const moves: ScheduleMove[] = [];
    for (const { id } of schedule.items) {
        if (!canMove(id)) continue;
        const { earliestStart, earliestFinish } = after.at.get(id)!;
        const starts = plannedOn(id)!;
        const isEarlier = earliestStart < starts;
        if (!isEarlier && !(earliestStart > starts && reached.has(id))) continue;
        const was = stored.get(id)!;
        moves.push({
            id,
            to: { startDate: was.plannedStart === null ? null : earliestStart, dueDate: was.plannedFinish === null ? null : earliestFinish },
            cause: isEarlier ? earlierBecause(id) : laterBecause(id),
        });
    }

    // ── What could not be met ──
    const reader = readSchedule(tightest.input, tightest.result);
    const holdOf = (id: string): ConstraintHold => {
        // One that is done holds nothing by itself: the chain begins with what waited for it.
        const first = reader.chainTo(id).find((step) => step.reason !== 'FINISHED')!;
        const at = first.id;
        if (first.reason === 'IN_PROGRESS' || first.reason === 'OVERRUN') return { kind: 'STARTED', id: at };
        if (first.reason !== 'START_DATE') return { kind: 'TODAY', id: at };
        const by = fixed.get(at) ?? notBefore.get(at)?.constraint;
        return by === undefined ? { kind: 'STAYS', id: at } : { kind: 'CONSTRAINT', constraint: by };
    };
    const unmet = constraints.flatMap(({ id, kind, date }, constraint): UnmetConstraint[] => {
        const missing = tree.leavesOf(id).flatMap((leaf) => {
            const at = after.at.get(leaf)!;
            const starts = plannedOn(leaf);
            if (kind === 'FINISH_BY') return deadlines.has(leaf) && at.earliestFinish > date! ? [{ leaf, day: at.earliestFinish }] : [];
            if (starts === null) return [];
            if (kind === 'FIXED') return at.earliestStart > starts ? [{ leaf, day: at.earliestStart }] : [];
            return at.earliestStart < date! ? [{ leaf, day: at.earliestStart }] : [];
        });
        // The one furthest from what was asked speaks for a parent.
        const [worst] = missing.sort((a, b) => (kind === 'NOT_BEFORE' ? a.day - b.day : b.day - a.day) || byString(a.leaf, b.leaf));
        if (!worst) return [];
        const stays: ConstraintHold = fixed.has(worst.leaf) ? { kind: 'CONSTRAINT', constraint: fixed.get(worst.leaf)! } : { kind: 'STAYS', id: worst.leaf };
        return [{ constraint, id: worst.leaf, day: worst.day, hold: kind === 'NOT_BEFORE' ? stays : holdOf(worst.leaf) }];
    });

    // ── What stays although the change reaches it, and what counts as no time ──
    const stays = new Set<string>();
    for (const id of reached.keys()) {
        if (canMove(id) || fixed.has(id)) continue;
        const starts = plannedOn(id);
        const at = after.at.get(id)!;
        if (starts !== null ? at.earliestStart > starts : statusOf(id) === 'open' || at.conflicts.includes('STARTS_BEFORE_BLOCKER_FINISHES')) stays.add(id);
    }
    // Without dates: what was named, and whatever an item with a day to end by waits for.
    const bearing = new Set(constraints.flatMap((c) => tree.leavesOf(c.id)));
    const waiting = [...deadlines.keys()];
    const walked = new Set<string>();
    while (waiting.length > 0) {
        const id = waiting.pop()!;
        if (walked.has(id) || statusOf(id) !== 'open') continue;
        walked.add(id);
        bearing.add(id);
        waiting.push(...near.before(id).keys());
    }
    for (const id of bearing) if (statusOf(id) === 'open' && after.at.get(id)!.unscheduled) stays.add(id);

    const outside = (p: Placed) => p.result.warnings.flatMap((w) => (w.code === 'SUMMARY_OUTSIDE_PLANNED_DATES' ? w.ids : []));
    const wasOutside = new Set(outside(before));
    return {
        ok: true,
        moves: moves.sort((a, b) => byString(a.id, b.id)),
        unmet,
        stays: [...stays].sort(byString),
        outgrown: outside(after).filter((id) => !wasOutside.has(id)),
    };
}
