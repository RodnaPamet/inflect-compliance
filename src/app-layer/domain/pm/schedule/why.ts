/**
 * The PM module's schedule: why an item or a milestone is late, or will be
 * (roadmap 7.5a). Beside the engine and never instead of it: every day in an
 * answer is one `computeSchedule` computed, and this file only reads back which
 * of the engine's own rules put it there. Pure and client-safe, no clock, no
 * database, no model; a schedule change as a proposal (7.5b) is to call the
 * same functions.
 *
 * **The walk.** From the item back to what comes first. A step is one item and
 * the one reason it starts, or ends, when the engine says (`engine.ts`, 5):
 *
 *   - finished: it ended on the day it ended (`FINISHED`);
 *   - started: it ends a full length after the day it really started
 *     (`IN_PROGRESS`), or, when that day has passed, today (`OVERRUN`);
 *   - not started: the engine starts it on the first working day of the latest
 *     of three days: today, its start date, the day its last blocker lets go.
 *     The one that binds is the reason: `NOT_STARTED`, `START_DATE`, `BLOCKED`.
 *     Only `BLOCKED` leads on, to that blocker; everything else is where the
 *     chain begins.
 *
 * **What binds.** A day binds when the item's first working day from it on is
 * the day the engine chose. So two blockers bind together when they end on a
 * Friday and on the Saturday after it: neither moves the item alone. The one
 * that ends last is followed (then the smaller id), the others are `tied`. When
 * today binds, nothing before it is asked: without its blockers the item would
 * start no earlier.
 *
 * **A parent** is a summary (decision 186): it ends when its last sub-item
 * does, so the chain goes on from that one, and a relation of a parent holds
 * its sub-items (`relation` names the two ends as they were drawn).
 *
 * **Late** is what the app calls late: past the item's own due date, its
 * milestone's or its project's. The engine's `lateDays` counts the last two,
 * and also an item that is on time itself but makes a later one miss
 * (`HOLDS_UP`); its own due date is the plan the engine measures its length by.
 */
import {
    addWorkingDays,
    compileCalendar,
    daysOffIn,
    nextWorkingDay,
    subtractWorkingDays,
    workingDayDiff,
    type CompiledCalendar,
    type DaysOff,
    type EpochDay,
} from './calendar';
import type { PlannedDates } from './span';
import { itemTree } from './tree';
import type { ItemSchedule, ScheduleEdge, ScheduleInput, ScheduleItem, ScheduleResult } from './types';

export type WhyReason =
    /** It is done: it ended when it ended. */
    | 'FINISHED'
    /** It has started, and its length from that day ends then. */
    | 'IN_PROGRESS'
    /** It has started, and its length has already run out: it ends today at the earliest. */
    | 'OVERRUN'
    /** It waits for `blocker`. */
    | 'BLOCKED'
    /** A person set its start date, and nothing else holds it that long. */
    | 'START_DATE'
    /** Nothing holds it any more, and it has not started: today is the first day it can. */
    | 'NOT_STARTED'
    /** It has sub-items: it ends when `blocker`, the last of them, does. */
    | 'SUB_ITEM'
    /** It has sub-items, they are all done, and it is still open. */
    | 'SUB_ITEMS_DONE';

export interface WhyStep {
    id: string;
    reason: WhyReason;
    /** The engine's first and last day of it. */
    start: EpochDay;
    finish: EpochDay;
    /** The engine's working days for it; 0 when it has no dates and counts as no time. */
    workingDays: number;
    /** The item this one waits for, or its last sub-item: the step before it. */
    blocker: string | null;
    /** The blocks relation that says so, by the two items it was drawn between (either can be a parent). */
    relation: ScheduleEdge | null;
    /** Others that hold it just as long: taking `blocker` away alone moves nothing. */
    tied: readonly string[];
    /** Its start date holds it just as long as its blocker. */
    startDateToo: boolean;
    /** The days off between the day that binds it and the day it starts. */
    gap: ({ from: EpochDay; to: EpochDay } & DaysOff) | null;
    /** The days off between its first day and its last. */
    inside: DaysOff;
    /** Started: the day its length ran out, or runs out. */
    lengthEnds: EpochDay | null;
    /** Started: how many working days after its start date. */
    startedLate: number;
    /** `START_DATE`: the day it could start without that date. */
    freeFrom: EpochDay | null;
    /** Open blockers without dates: the engine gives them no time, so the real end can be later. */
    undatedBlockers: readonly string[];
}

export type Deadline = 'DUE_DATE' | 'MILESTONE' | 'PROJECT';

export interface MissedDeadline {
    deadline: Deadline;
    date: EpochDay;
    /** Working days after it, on the item's own calendar. */
    days: number;
    /** The date itself has passed: late now, not only by the plan. */
    passed: boolean;
}

export type WhyState =
    /** It ends after a deadline that has passed. */
    | 'LATE'
    /** It ends after a deadline still to come. */
    | 'WILL_BE_LATE'
    /** It is on time and makes a later item (`affected`) miss its deadline. */
    | 'HOLDS_UP'
    | 'ON_TIME'
    /** No due date, no milestone and no project date to be late for. */
    | 'NO_DEADLINE'
    /** Without dates, and nothing dated holds it: the engine places it nowhere. */
    | 'NO_DATES'
    | 'CLOSED';

export interface WhyItem {
    id: string;
    state: WhyState;
    /** The day the engine computes for its end; `null` when it computes none. */
    finish: EpochDay | null;
    missed: readonly MissedDeadline[];
    /** The first cause first, the item itself last; empty when nothing is late. */
    steps: readonly WhyStep[];
    /** `HOLDS_UP`: the item that misses a deadline because of it (one of its own sub-items, for a parent). */
    affected: { id: string; finish: EpochDay; missed: readonly MissedDeadline[] } | null;
}

export interface WhyMilestone {
    state: Exclude<WhyState, 'HOLDS_UP'>;
    /** The last day of the last of its items. */
    finish: EpochDay | null;
    /** Its items that end after it, the latest first; a parent is left out when a sub-item of its own is here. */
    late: ReadonlyArray<{ id: string; finish: EpochDay; days: number }>;
    /** What makes the first of `late` end then. */
    steps: readonly WhyStep[];
    /** Its open items the engine places nowhere. */
    undated: readonly string[];
}

type OkSchedule = Extract<ScheduleResult, { ok: true }>;

const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const NO_DAYS_OFF: DaysOff = Object.freeze({ weekend: 0, holidays: [] });

/** What reads one answer of the engine back. Built once for an answer; each question then costs what it walks. */
export interface ScheduleReader {
    /** The steps that lead to an item's end, the first cause first and the item last. */
    chainTo(id: string): WhyStep[];
    /** Why one item is late. `ownDue` is the due date it is held to, when that is not the one in the input (a "what if"). */
    whyItem(id: string, ownDue?: EpochDay | null): WhyItem;
    /** Why a milestone is late, by the items that belong to it. */
    whyMilestone(due: EpochDay | null, ids: readonly string[]): WhyMilestone;
}

export function readSchedule(input: ScheduleInput, result: OkSchedule): ScheduleReader {
    const { asOf } = input;
    const items = new Map(input.items.map((i) => [i.id, i]));
    const placed = new Map(result.items.map((i) => [i.id, i]));
    const calendars = new Map(input.calendars.map((c) => [c.id, compileCalendar(c)]));
    const tree = itemTree(input.items);
    const into = new Map<string, ScheduleEdge[]>();
    const outOf = new Map<string, ScheduleEdge[]>();
    for (const e of input.edges) {
        if (tree.withinFamily(e)) continue;
        for (const [side, id] of [[into, e.to], [outOf, e.from]] as const) {
            const list = side.get(id);
            if (list) list.push(e);
            else side.set(id, [e]);
        }
    }

    const itemOf = (id: string): ScheduleItem => {
        const item = items.get(id);
        if (!item) throw new Error(`readSchedule: ${id} is not in the schedule`);
        return item;
    };
    const placeOf = (id: string): ItemSchedule => placed.get(id)!;
    const calOf = (id: string): CompiledCalendar => calendars.get(itemOf(id).calendarId)!;
    const isLive = (id: string): boolean => itemOf(id).status !== 'done';

    /** The relations that hold a leaf: its own first, then its parents'. */
    const relationsOf = (id: string, side: ReadonlyMap<string, readonly ScheduleEdge[]>): ScheduleEdge[] =>
        [id, ...tree.ancestorsOf(id)].flatMap((x) => side.get(x) ?? []);

    /** The leaves a leaf waits for, or is waited for by, each with the first relation that says so. */
    const neighbours = (id: string, side: 'before' | 'after'): Map<string, ScheduleEdge> => {
        const out = new Map<string, ScheduleEdge>();
        for (const e of relationsOf(id, side === 'before' ? into : outOf)) {
            for (const leaf of tree.leavesOf(side === 'before' ? e.from : e.to)) if (!out.has(leaf)) out.set(leaf, e);
        }
        return out;
    };

    /** Placed, but out of the engine's passes: it holds nothing and is late for nothing. */
    const isFloating = (id: string): boolean => {
        const p = placeOf(id);
        if (!p.unscheduled) return false;
        return p.summary || !isLive(id) || (relationsOf(id, into).length === 0 && relationsOf(id, outOf).length === 0);
    };

    /** The first day after it that another may start, as the engine passed it on; null when it holds nothing. */
    const releaseOf = (id: string): EpochDay | null => {
        const p = placeOf(id);
        if (p.unscheduled && !isLive(id)) return null;
        return p.durationDays > 0 ? p.earliestFinish + 1 : p.earliestStart;
    };

    /** The start date as "not before": none when the two dates are the wrong way round (the engine's reading). */
    const notBeforeOf = (item: ScheduleItem): EpochDay | null =>
        item.plannedStart !== null && item.plannedFinish !== null && item.plannedStart > item.plannedFinish ? null : item.plannedStart;

    const base = (id: string): WhyStep => {
        const p = placeOf(id);
        return {
            id,
            reason: 'NOT_STARTED',
            start: p.earliestStart,
            finish: p.earliestFinish,
            workingDays: p.durationDays,
            blocker: null,
            relation: null,
            tied: [],
            startDateToo: false,
            gap: null,
            inside: p.durationDays > 0 ? daysOffIn(calOf(id), p.earliestStart, p.earliestFinish) : NO_DAYS_OFF,
            lengthEnds: null,
            startedLate: 0,
            freeFrom: null,
            undatedBlockers: [],
        };
    };

    const leafStep = (id: string): WhyStep => {
        const item = itemOf(id);
        const cal = calOf(id);
        const step = base(id);
        const start = notBeforeOf(item);
        if (item.status === 'done') return { ...step, reason: 'FINISHED' };
        if (item.status === 'started') {
            const lengthEnds = addWorkingDays(cal, step.start, step.workingDays - 1);
            return {
                ...step,
                reason: lengthEnds < step.finish ? 'OVERRUN' : 'IN_PROGRESS',
                lengthEnds,
                startedLate: start === null ? 0 : Math.max(0, workingDayDiff(cal, start, step.start)),
            };
        }
        const binds = (day: EpochDay): boolean => nextWorkingDay(cal, day) === step.start;
        const gapFrom = (day: EpochDay): WhyStep['gap'] =>
            day < step.start ? { from: day, to: step.start - 1, ...daysOffIn(cal, day, step.start - 1) } : null;

        const before = neighbours(id, 'before');
        const blockers = [...before.keys()]
            .map((b) => ({ id: b, release: releaseOf(b) }))
            .filter((b): b is { id: string; release: EpochDay } => b.release !== null)
            .sort((a, b) => b.release - a.release || byString(a.id, b.id));
        const undated = blockers.filter((b) => isLive(b.id) && placeOf(b.id).unscheduled).map((b) => b.id);
        const holding = blockers.filter((b) => binds(b.release));
        const [first, ...others] = holding;
        if (binds(asOf)) return { ...step, gap: gapFrom(asOf), undatedBlockers: undated };
        if (first) {
            return {
                ...step,
                reason: 'BLOCKED',
                blocker: first.id,
                relation: before.get(first.id)!,
                tied: others.map((b) => b.id),
                startDateToo: start !== null && binds(start),
                gap: gapFrom(first.release),
                undatedBlockers: undated.filter((b) => b !== first.id),
            };
        }
        // Neither today nor a blocker: only its start date is left, so there is one.
        return {
            ...step,
            reason: 'START_DATE',
            gap: gapFrom(start!),
            freeFrom: nextWorkingDay(cal, Math.max(asOf, ...blockers.map((b) => b.release))),
            undatedBlockers: undated,
        };
    };

    /** The sub-item a parent ends with: the last to end, one still open before one that is done, then the smaller id. */
    const lastLeafOf = (id: string): { last: string; tied: string[] } | null => {
        const leaves = tree
            .leavesOf(id)
            .filter((l) => !isFloating(l))
            .sort((a, b) => placeOf(b).earliestFinish - placeOf(a).earliestFinish || Number(isLive(b)) - Number(isLive(a)) || byString(a, b));
        const [last, ...others] = leaves;
        if (last === undefined) return null;
        return { last, tied: others.filter((l) => isLive(l) && placeOf(l).earliestFinish === placeOf(last).earliestFinish) };
    };

    /** The open sub-item the engine finds latest (its `lateDays` is its parent's). */
    const latestLeafOf = (id: string): string | undefined =>
        tree
            .leavesOf(id)
            .filter((l) => isLive(l) && placeOf(l).lateDays > 0)
            .sort((a, b) => placeOf(b).lateDays - placeOf(a).lateDays || byString(a, b))[0];

    /** An open parent whose sub-items are all done: nothing is left to do but to close it. */
    const onlyItIsOpen = (id: string): boolean => {
        const p = placeOf(id);
        return p.summary && !p.unscheduled && isLive(id) && tree.leavesOf(id).every((l) => !isLive(l));
    };

    /** The day it ends for a deadline: the engine's, and today at the earliest for a parent that is only still open. */
    const endOf = (id: string): EpochDay => (onlyItIsOpen(id) ? Math.max(asOf, placeOf(id).earliestFinish) : placeOf(id).earliestFinish);

    const chainTo = (id: string): WhyStep[] => {
        const steps: WhyStep[] = [];
        let next: string | null = id;
        if (placeOf(id).summary) {
            const end = isLive(id) && !onlyItIsOpen(id) ? lastLeafOf(id) : null;
            if (!isLive(id)) steps.push({ ...base(id), reason: 'FINISHED' });
            else if (end) steps.push({ ...base(id), reason: 'SUB_ITEM', blocker: end.last, tied: end.tied });
            else if (onlyItIsOpen(id)) steps.push({ ...base(id), reason: 'SUB_ITEMS_DONE' });
            next = end?.last ?? null;
        }
        // The engine refused a loop, so this ends.
        while (next !== null) {
            const step = leafStep(next);
            steps.push(step);
            next = step.blocker;
        }
        return steps.reverse();
    };

    const deadlinesOf = (id: string, ownDue: EpochDay | null): Array<{ deadline: Deadline; date: EpochDay }> => {
        const item = itemOf(id);
        const dates: Array<[Deadline, EpochDay | null]> = [
            ['DUE_DATE', ownDue],
            ['MILESTONE', item.milestoneDue],
            ['PROJECT', item.projectDue],
        ];
        return dates.flatMap(([deadline, date]) => (date === null ? [] : [{ deadline, date }]));
    };

    const missedOf = (id: string, ownDue: EpochDay | null): MissedDeadline[] => {
        if (!isLive(id) || isFloating(id)) return [];
        const finish = endOf(id);
        return deadlinesOf(id, ownDue)
            .filter((d) => finish > d.date)
            .map((d) => ({ ...d, days: workingDayDiff(calOf(id), d.date, finish), passed: d.date < asOf }));
    };

    /** The item whose deadline the engine measures an on-time item against: over the relation that leaves it the least room, on to one that misses. */
    const affectedBy = (id: string): WhyItem['affected'] => {
        let at = id;
        for (;;) {
            // Its own due date is no deadline of the engine's; the two that are decide where the walk ends.
            const missed = missedOf(at, null);
            if (missed.length > 0) return { id: at, finish: placeOf(at).earliestFinish, missed };
            const next = [...neighbours(at, 'after').keys()]
                .filter((s) => itemOf(s).status === 'open' && placeOf(s).lateDays > 0)
                .sort((a, b) => placeOf(a).latestStart - placeOf(b).latestStart || byString(a, b))[0];
            if (next === undefined) return null;
            at = next;
        }
    };

    const whyItem = (id: string, ownDue: EpochDay | null = itemOf(id).plannedFinish): WhyItem => {
        const p = placeOf(id);
        const none = { id, missed: [], steps: [], affected: null };
        if (!isLive(id)) return { ...none, state: 'CLOSED', finish: p.unscheduled ? null : p.earliestFinish };
        if (isFloating(id)) return { ...none, state: 'NO_DATES', finish: null };
        const finish = p.earliestFinish;
        const missed = missedOf(id, ownDue);
        if (missed.length > 0) {
            return { id, state: missed.some((m) => m.passed) ? 'LATE' : 'WILL_BE_LATE', finish, missed, steps: chainTo(id), affected: null };
        }
        // Of a parent one sub-item is behind it: that one's end is what there is to explain.
        const behind = p.lateDays > 0 ? (p.summary ? latestLeafOf(id) : id) : undefined;
        const affected = behind === undefined ? null : affectedBy(behind);
        if (affected) return { ...none, state: 'HOLDS_UP', finish, steps: chainTo(behind!), affected };
        if (p.unscheduled) return { ...none, state: 'NO_DATES', finish: null };
        return { ...none, state: deadlinesOf(id, ownDue).length > 0 ? 'ON_TIME' : 'NO_DEADLINE', finish };
    };

    const whyMilestone = (due: EpochDay | null, ids: readonly string[]): WhyMilestone => {
        const live = ids.filter(isLive);
        const dated = ids.filter((id) => !placeOf(id).unscheduled);
        const finish = dated.length > 0 ? Math.max(...dated.map((id) => placeOf(id).earliestFinish)) : null;
        const undated = live.filter((id) => placeOf(id).unscheduled).sort(byString);
        const none = { finish, late: [], steps: [], undated };
        if (due === null) return { ...none, state: 'NO_DEADLINE' };
        if (live.length === 0) return { ...none, state: 'CLOSED' };
        const over = live.flatMap((id) => {
            const m = missedOf(id, null).find((x) => x.deadline === 'MILESTONE');
            return m ? [{ id, finish: endOf(id), days: m.days }] : [];
        });
        const inList = new Set(over.map((o) => o.id));
        const covered = new Set(over.flatMap((o) => [...tree.ancestorsOf(o.id)]).filter((id) => inList.has(id)));
        const late = over.filter((o) => !covered.has(o.id)).sort((a, b) => b.finish - a.finish || b.days - a.days || byString(a.id, b.id));
        if (late.length === 0) return { ...none, state: undated.length === live.length ? 'NO_DATES' : 'ON_TIME' };
        return { state: due < asOf ? 'LATE' : 'WILL_BE_LATE', finish, late, steps: chainTo(late[0]!.id), undated };
    };

    return { chainTo, whyItem, whyMilestone };
}

/** One thing a person can try on one item: how long it takes, when it starts, when it is due. */
export type WhatIfChange = { days: number } | { startDate: EpochDay } | { dueDate: EpochDay };

/** What there is to try on an item: nothing on one that is done, and no start date on one that has started (the engine reads the day it really did). */
export function whatIfFields(item: ScheduleItem, schedule: ItemSchedule): ReadonlyArray<'days' | 'startDate' | 'dueDate'> {
    if (item.status === 'done' || schedule.summary) return [];
    return item.status === 'started' ? ['days', 'dueDate'] : ['days', 'startDate', 'dueDate'];
}

/**
 * The dates an item would have to carry for the change, for the engine to read
 * them as it reads any others:
 *
 *   - **a length** keeps the start date (else the due date, and the item starts
 *     that much earlier). An item without dates starts where the engine puts it;
 *   - **a start date** moves the item: the due date follows, the length stays;
 *   - **a due date** keeps the start date, so the length follows; one before the
 *     start date takes the start with it, and the length stays.
 */
export function whatIfDates(item: ScheduleItem, schedule: ItemSchedule, cal: CompiledCalendar, change: WhatIfChange): PlannedDates {
    const { plannedStart, plannedFinish: due } = item;
    const start = plannedStart !== null && due !== null && plannedStart > due ? null : plannedStart;
    const length = Math.max(1, schedule.durationDays);
    if ('days' in change) {
        if (start === null && due !== null) return { startDate: subtractWorkingDays(cal, due, change.days - 1), dueDate: due };
        const from = start ?? schedule.earliestStart;
        return { startDate: from, dueDate: addWorkingDays(cal, from, change.days - 1) };
    }
    if ('startDate' in change) {
        return { startDate: change.startDate, dueDate: due === null ? null : addWorkingDays(cal, change.startDate, length - 1) };
    }
    if (start === null || start <= change.dueDate) return { startDate: start, dueDate: change.dueDate };
    return { startDate: subtractWorkingDays(cal, change.dueDate, length - 1), dueDate: change.dueDate };
}
