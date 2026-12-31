/**
 * Why an item or a milestone is late, as the panel, the assistant's tool and a
 * later proposal read it (roadmap 7.5a). Client-safe and pure: a timeline read
 * in (`timeline.ts`), an answer out. The one engine places the items, the walk
 * back over its answer (`domain/pm/schedule/why.ts`) finds the causes, and this
 * file gives them their keys, titles and dates, and keeps the answer small.
 *
 *   - **Only what the timeline read holds is named**, and that read holds only
 *     what the caller sees. A blocker it does not see is counted by the usecase
 *     (`hiddenBlockers`), never named, and never part of a date.
 *   - **"What if"** is the same engine over the same read with one item's dates
 *     changed in memory (`withRowDates`, as the timeline's own preview does).
 *     Nothing is stored and nothing is returned that could be.
 *   - **Bounded.** A long chain keeps its beginning and its end and says how
 *     many items it left out between; a list beside a step names three.
 */
import { compileCalendar, fromEpochDay, toEpochDay, workingDayDiff, type CompiledCalendar, type EpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import { computeSchedule } from '@/app-layer/domain/pm/schedule/engine';
import type { ScheduleInput, ScheduleResult } from '@/app-layer/domain/pm/schedule/types';
import { readSchedule, whatIfDates, whatIfFields, type Deadline, type MissedDeadline, type WhatIfChange, type WhyReason, type WhyState, type WhyStep } from '@/app-layer/domain/pm/schedule/why';

import { scheduleInputOf, scheduleStatusOf, scopeFinishOf, withRowDates, workingDaysPast, workspaceCalendarOf, type TimelineData, type TimelineRow } from './timeline';

/** The steps of a longer chain that are told: its beginning, where the cause is, and its end. */
export const WHY_FIRST_STEPS = 8;
export const WHY_LAST_STEPS = 7;
/** Names beside a step; the rest are counted. */
export const WHY_BESIDE_LIMIT = 3;
/** Late items of a milestone that are listed, and items of a loop that are named. */
export const WHY_LIST_LIMIT = 10;
/** The longest length a "what if" may give an item, in working days (about four years). */
export const WHAT_IF_MAX_DAYS = 1_000;

export interface WhyItemRef {
    workItemId: string;
    key: string;
    title: string;
    /** It belongs to another project: what holds it up there is not in this project's timeline, and not looked at. */
    otherProject: boolean;
}

/** Some names, and how many there are besides. */
export interface WhyNames {
    items: WhyItemRef[];
    more: number;
}

export type WhatIfField = 'days' | 'startDate' | 'dueDate';

/** One link of the chain. Dates are `YYYY-MM-DD`; what each field means is said in `domain/pm/schedule/why.ts`. */
export interface WhyLink {
    item: WhyItemRef;
    reason: WhyReason;
    startDate: string;
    finishDate: string;
    workingDays: number;
    /** Its own dates, as a person set them. */
    plannedStart: string | null;
    plannedFinish: string | null;
    /** `BLOCKED`: what it waits for; `SUB_ITEM`: its last sub-item. With the day that one ends. */
    waitsFor: { item: WhyItemRef; finishDate: string } | null;
    /** The two ends of the relation, when it was drawn on a parent of one of them. */
    relation: { from: WhyItemRef; to: WhyItemRef } | null;
    tied: WhyNames;
    startDateToo: boolean;
    gap: { from: string; to: string; weekend: number; holidays: number } | null;
    holidaysInside: number;
    lengthEnds: string | null;
    startedLate: number;
    freeFrom: string | null;
    undatedBlockers: WhyNames;
    /** Open items that block it, or a parent of it, and that the reader may not see. Counted only. */
    hiddenBlockers: number;
    /** What a "what if" may change on it. */
    whatIf: readonly WhatIfField[];
}

export interface WhyMissed {
    deadline: Deadline;
    /** The milestone's or the project's name. */
    name: string | null;
    date: string;
    days: number;
    passed: boolean;
}

export interface WhatIfAsked {
    workItemId: string;
    days?: number;
    startDate?: string;
    dueDate?: string;
}

/** What the engine says of one thing, with the dates as they are and with the change. */
export interface WhatIfEffect {
    of: 'ITEM' | 'MILESTONE' | 'PROJECT';
    /** An item's key, a milestone's or a project's name. */
    name: string;
    before: { finishDate: string; missed: WhyMissed[] };
    after: { finishDate: string; missed: WhyMissed[] };
    /** Working days later; negative when earlier. */
    moved: number;
}

export interface WhatIfAnswer {
    item: WhyItemRef;
    field: WhatIfField;
    /** The dates the item was given for it. */
    startDate: string | null;
    dueDate: string | null;
    workingDays: number;
    effects: WhatIfEffect[];
}

export type WhyLateState =
    | WhyState
    /** Items that block each other in a loop: the engine computes no date. */
    | 'CYCLE'
    /** More items or relations than one timeline holds. */
    | 'TOO_LARGE';

export interface WhyLate {
    of: { kind: 'ITEM'; item: WhyItemRef } | { kind: 'MILESTONE'; milestoneId: string; name: string; /** Its page's address goes by it. */ projectKey: string };
    /** Today, as the timeline has it. */
    asOf: string;
    state: WhyLateState;
    /** The day the engine computes for the end; `null` when it computes none. */
    finishDate: string | null;
    missed: WhyMissed[];
    /** The first cause first; the item itself, or the milestone's last item, at the end. */
    chain: WhyLink[];
    /** Items of a longer chain left out after the first `WHY_FIRST_STEPS`. */
    leftOut: number;
    /** `HOLDS_UP`: the item that misses a deadline because of this one; `subItem` when it is one of its own. */
    affected: { item: WhyItemRef; subItem: boolean; finishDate: string; missed: WhyMissed[] } | null;
    /** A milestone's items that end after it, the latest first. */
    lateItems: { total: number; items: Array<{ item: WhyItemRef; finishDate: string; days: number }>; more: number } | null;
    /** Open items without dates, of whose end the engine knows nothing: a milestone's, and in `NO_DATES` an item's own sub-items. */
    undatedItems: number;
    /** Of the item itself, also when nothing it sees makes it late: open items that block it, or a parent of it, and that the reader may not see. */
    hiddenBlockers: number;
    /** `CYCLE`: the items of the loop, each blocking the next and the last the first. */
    loop: WhyNames | null;
    /** `TOO_LARGE`: how many there are and how many a timeline holds. */
    size: { count: number; limit: number; what: 'items' | 'relations' } | null;
    whatIf: WhatIfAnswer | null;
}

/** The reasons under which an item still waits: the only ones a blocker, seen or not, bears on. */
const WAITING: ReadonlySet<WhyReason> = new Set(['BLOCKED', 'START_DATE', 'NOT_STARTED']);

/** An item and its parents as far as the timeline has them: whatever blocks one of them holds the item. */
function familyOf(data: TimelineData, id: string): string[] {
    const rows = new Map(data.rows.map((r) => [r.id, r]));
    const out: string[] = [];
    for (let at = rows.get(id); at !== undefined && !out.includes(at.id); at = at.parentId === null ? undefined : rows.get(at.parentId)) out.push(at.id);
    return out;
}

/** The items whose blockers the reader may not see are to be counted for an answer. */
export function countHiddenFor(data: TimelineData, why: WhyLate): string[] {
    const waiting = why.chain.filter((l) => WAITING.has(l.reason)).map((l) => l.item.workItemId);
    const own = why.of.kind === 'ITEM' && isOpen(data, why.of.item.workItemId) ? [why.of.item.workItemId] : [];
    return [...new Set([...waiting, ...own].flatMap((id) => familyOf(data, id)))];
}

const isOpen = (data: TimelineData, id: string): boolean => {
    const row = data.rows.find((r) => r.id === id);
    return row !== undefined && scheduleStatusOf(row.stateCategory) === 'open';
};

/** The answer with those counts in it. */
export function withHiddenBlockers(data: TimelineData, why: WhyLate, hidden: ReadonlyMap<string, number>): WhyLate {
    const of = (id: string) => familyOf(data, id).reduce((sum, x) => sum + (hidden.get(x) ?? 0), 0);
    return {
        ...why,
        hiddenBlockers: why.of.kind === 'ITEM' && isOpen(data, why.of.item.workItemId) ? of(why.of.item.workItemId) : 0,
        chain: why.chain.map((l) => (WAITING.has(l.reason) ? { ...l, hiddenBlockers: of(l.item.workItemId) } : l)),
    };
}

/** Whether an answer has something to say on a page that asks by itself: something late, or late already with no way to say why. */
export function worthShowing(why: WhyLate): boolean {
    if (why.state === 'LATE' || why.state === 'WILL_BE_LATE' || why.state === 'HOLDS_UP') return true;
    return (why.state === 'CYCLE' || why.state === 'TOO_LARGE' || why.state === 'NO_DATES') && why.missed.length > 0;
}

/** A "what if" on an item that is not in the chain, or on a field that would change nothing there. */
export class WhatIfRefused extends Error {
    constructor(readonly why: 'NOT_IN_CHAIN' | 'CHANGES_NOTHING') {
        super(why);
    }
}

type Ok = Extract<ScheduleResult, { ok: true }>;

/** One timeline read, placed by the engine and read back. */
interface Placed {
    data: TimelineData;
    input: ScheduleInput;
    result: ScheduleResult;
}

function place(data: TimelineData): Placed {
    const input = scheduleInputOf(data);
    return { data, input, result: computeSchedule(input) };
}

const dayOf = (d: EpochDay): string => fromEpochDay(d);

/** The names an answer uses, out of the timeline read. */
function namesOf(data: TimelineData) {
    const rows = new Map(data.rows.map((r) => [r.id, r]));
    const milestones = new Map(data.milestones.map((m) => [m.id, m]));
    const projects = new Map(data.projects.map((p) => [p.id, p]));
    const refOf = (row: TimelineRow): WhyItemRef => ({ workItemId: row.id, key: row.key, title: row.title, otherProject: row.context });
    const ref = (id: string): WhyItemRef => refOf(rows.get(id)!);
    const some = (ids: readonly string[], limit = WHY_BESIDE_LIMIT): WhyNames => ({ items: ids.slice(0, limit).map(ref), more: Math.max(0, ids.length - limit) });
    const missed = (id: string, list: readonly MissedDeadline[]): WhyMissed[] => {
        const row = rows.get(id)!;
        const nameOf: Record<Deadline, string | null> = {
            DUE_DATE: null,
            MILESTONE: (row.milestoneId && milestones.get(row.milestoneId)?.name) || null,
            PROJECT: projects.get(row.projectId)?.name ?? null,
        };
        return list.map((m) => ({ deadline: m.deadline, name: nameOf[m.deadline], date: dayOf(m.date), days: m.days, passed: m.passed }));
    };
    return { rows, milestones, projects, ref, refOf, some, missed };
}

/** An answer with nothing in it yet but what it is about. */
export function emptyWhy(of: WhyLate['of'], asOf: string, state: WhyLateState): WhyLate {
    return { of, asOf, state, finishDate: null, missed: [], chain: [], leftOut: 0, affected: null, lateItems: null, undatedItems: 0, hiddenBlockers: 0, loop: null, size: null, whatIf: null };
}

/** The deadlines that have passed already, for an answer the engine could not give: counted in the workspace's working days. */
export function passedDeadlines(dates: ReadonlyArray<{ deadline: Deadline; name: string | null; date: string | null }>, asOf: string, days: (date: string) => number): WhyMissed[] {
    return dates.flatMap((d) => (d.date !== null && d.date < asOf ? [{ deadline: d.deadline, name: d.name, date: d.date, days: days(d.date), passed: true }] : []));
}

/** The chain as an answer tells it: names, dates, and only its two ends when it is long. */
function linksOf(steps: readonly WhyStep[], { input, result }: Placed & { result: Ok }, names: ReturnType<typeof namesOf>): Pick<WhyLate, 'chain' | 'leftOut'> {
    const items = new Map(input.items.map((i) => [i.id, i]));
    const placed = new Map(result.items.map((i) => [i.id, i]));
    const link = (s: WhyStep): WhyLink => {
        const row = names.rows.get(s.id)!;
        const drawnElsewhere = s.relation !== null && (s.relation.from !== s.blocker || s.relation.to !== s.id);
        return {
            item: names.ref(s.id),
            reason: s.reason,
            startDate: dayOf(s.start),
            finishDate: dayOf(s.finish),
            workingDays: s.workingDays,
            plannedStart: row.startDate,
            plannedFinish: row.dueDate,
            waitsFor: s.blocker === null ? null : { item: names.ref(s.blocker), finishDate: dayOf(placed.get(s.blocker)!.earliestFinish) },
            relation: drawnElsewhere ? { from: names.ref(s.relation!.from), to: names.ref(s.relation!.to) } : null,
            tied: names.some(s.tied),
            startDateToo: s.startDateToo,
            gap: s.gap === null ? null : { from: dayOf(s.gap.from), to: dayOf(s.gap.to), weekend: s.gap.weekend, holidays: s.gap.holidays.length },
            holidaysInside: s.inside.holidays.length,
            lengthEnds: s.lengthEnds === null ? null : dayOf(s.lengthEnds),
            startedLate: s.startedLate,
            freeFrom: s.freeFrom === null ? null : dayOf(s.freeFrom),
            undatedBlockers: names.some(s.undatedBlockers),
            hiddenBlockers: 0,
            whatIf: whatIfFields(items.get(s.id)!, placed.get(s.id)!),
        };
    };
    const leftOut = Math.max(0, steps.length - WHY_FIRST_STEPS - WHY_LAST_STEPS);
    const told = leftOut === 0 ? steps : [...steps.slice(0, WHY_FIRST_STEPS), ...steps.slice(-WHY_LAST_STEPS)];
    return { chain: told.map(link), leftOut };
}

const changeOf = (asked: WhatIfAsked): { field: WhatIfField; change: WhatIfChange } =>
    asked.days !== undefined
        ? { field: 'days', change: { days: asked.days } }
        : asked.startDate !== undefined
          ? { field: 'startDate', change: { startDate: toEpochDay(asked.startDate) } }
          : { field: 'dueDate', change: { dueDate: toEpochDay(asked.dueDate!) } };

/** One day of the engine's with the change and without: what a "what if" says of one thing. */
interface Measured {
    finish: EpochDay;
    missed: WhyMissed[];
}

/**
 * The change, run through the engine, and what it does to the things named in
 * `measure`. `steps` are the ids the person may choose from.
 */
function tryOut(
    before: Placed & { result: Ok },
    asked: WhatIfAsked,
    choices: ReadonlySet<string>,
    measure: (p: Placed & { result: Ok }, changed: { id: string; dueDate: EpochDay | null } | null) => Array<{ of: WhatIfEffect['of']; name: string; cal: CompiledCalendar; at: Measured | null }>,
): WhatIfAnswer {
    const { field, change } = changeOf(asked);
    const item = before.input.items.find((i) => i.id === asked.workItemId);
    const schedule = before.result.items.find((i) => i.id === asked.workItemId);
    if (!item || !schedule || !choices.has(item.id)) throw new WhatIfRefused('NOT_IN_CHAIN');
    if (!whatIfFields(item, schedule).includes(field)) throw new WhatIfRefused('CHANGES_NOTHING');
    const cal = compileCalendar(before.input.calendars.find((c) => c.id === item.calendarId)!);
    const dates = whatIfDates(item, schedule, cal, change);
    const [startDate, dueDate] = [dates.startDate, dates.dueDate].map((d) => (d === null ? null : dayOf(d)));
    const after = place(withRowDates(before.data, [{ id: item.id, startDate: startDate!, dueDate: dueDate! }]));
    // The relations are as they were, so the engine that placed them once does again.
    if (!after.result.ok) throw new Error(`why-late: the engine refused a change of dates (${after.result.error})`);
    const placed = { ...after, result: after.result };
    const was = measure(before, null);
    const is = measure(placed, { id: item.id, dueDate: field === 'dueDate' ? dates.dueDate : item.plannedFinish });
    return {
        item: namesOf(before.data).ref(item.id),
        field,
        startDate: startDate!,
        dueDate: dueDate!,
        workingDays: placed.result.items.find((i) => i.id === item.id)!.durationDays,
        effects: was.flatMap((w, i) => {
            const now = is[i]!;
            if (w.at === null || now.at === null) return [];
            return [
                {
                    of: w.of,
                    name: w.name,
                    before: { finishDate: dayOf(w.at.finish), missed: w.at.missed },
                    after: { finishDate: dayOf(now.at.finish), missed: now.at.missed },
                    moved: workingDayDiff(w.cal, w.at.finish, now.at.finish),
                },
            ];
        }),
    };
}

type Effects = ReturnType<Parameters<typeof tryOut>[3]>;

/** An item, a milestone and the project in one placed timeline, as a "what if" compares them. */
function measuresOf(p: Placed & { result: Ok }, changed: { id: string; dueDate: EpochDay | null } | null) {
    const names = namesOf(p.data);
    const reader = readSchedule(p.input, p.result);
    const cals = new Map(p.input.calendars.map((c) => [c.id, compileCalendar(c)]));
    const workspace = workspaceCalendarOf(p.data)!;
    return {
        item: (id: string): Effects[number] => {
            const why = changed?.id === id ? reader.whyItem(id, changed.dueDate) : reader.whyItem(id);
            const row = names.rows.get(id)!;
            return { of: 'ITEM', name: row.key, cal: cals.get(row.calendarId)!, at: why.finish === null ? null : { finish: why.finish, missed: names.missed(id, why.missed) } };
        },
        milestone: (id: string | null): Effects => {
            const milestone = id === null ? undefined : names.milestones.get(id);
            if (!milestone) return [];
            const why = reader.whyMilestone(milestone.dueDate === null ? null : toEpochDay(milestone.dueDate), milestoneRows(p.data, milestone.id));
            const missed = why.late.length === 0 ? [] : [{ deadline: 'MILESTONE' as const, name: milestone.name, date: milestone.dueDate!, days: why.late[0]!.days, passed: milestone.dueDate! < p.data.asOf }];
            return [{ of: 'MILESTONE', name: milestone.name, cal: workspace, at: why.finish === null ? null : { finish: why.finish, missed } }];
        },
        project: (id: string): Effects => {
            const project = names.projects.get(id);
            const finish = scopeFinishOf(p.data, p.result.items);
            if (!project) return [];
            const days = project.dueDate === null ? 0 : workingDaysPast(p.data, project.dueDate, finish);
            const missed = days === 0 ? [] : [{ deadline: 'PROJECT' as const, name: project.name, date: project.dueDate!, days, passed: project.dueDate! < p.data.asOf }];
            return [{ of: 'PROJECT', name: project.name, cal: workspace, at: finish === null ? null : { finish: toEpochDay(finish), missed } }];
        },
    };
}

/** The items of a milestone the engine was given: its project's own, never a row that is only context. */
const milestoneRows = (data: TimelineData, milestoneId: string): string[] =>
    data.rows.filter((r) => !r.context && r.milestoneId === milestoneId && scheduleStatusOf(r.stateCategory) !== null).map((r) => r.id);

/** An item's own sub-items that are neither done nor cancelled. */
const openSubItems = (data: TimelineData, id: string): number =>
    data.rows.filter((r) => !r.context && r.parentId === id && scheduleStatusOf(r.stateCategory) !== null && scheduleStatusOf(r.stateCategory) !== 'done').length;

function loopOf(result: Extract<ScheduleResult, { error: 'CYCLE' }>, names: ReturnType<typeof namesOf>): WhyNames {
    return names.some(result.cycle, WHY_LIST_LIMIT);
}

/** Why one item of a project's timeline is late. `null` when the item is not in it. */
export function explainItem(data: TimelineData, workItemId: string, asked: WhatIfAsked | null = null): WhyLate | null {
    const names = namesOf(data);
    const row = names.rows.get(workItemId);
    if (!row) return null;
    const of = { kind: 'ITEM' as const, item: names.refOf(row) };
    // A cancelled item is not in the engine's input, and a closed one has nothing to be late for.
    const status = scheduleStatusOf(row.stateCategory);
    if (status === null || status === 'done') return emptyWhy(of, data.asOf, 'CLOSED');
    const placed = place(data);
    const { result } = placed;
    // For an answer without a computed end: the deadlines that are behind it whatever the plan says.
    const passed = (): WhyMissed[] => {
        const milestone = row.milestoneId ? names.milestones.get(row.milestoneId) : undefined;
        const project = names.projects.get(row.projectId);
        return passedDeadlines(
            [
                { deadline: 'DUE_DATE', name: null, date: row.dueDate },
                { deadline: 'MILESTONE', name: milestone?.name ?? null, date: milestone?.dueDate ?? null },
                { deadline: 'PROJECT', name: project?.name ?? null, date: project?.dueDate ?? null },
            ],
            data.asOf,
            (date) => workingDaysPast(data, date, data.asOf),
        );
    };
    if (!result.ok) {
        const missed = passed();
        if (result.error === 'TOO_LARGE') return { ...emptyWhy(of, data.asOf, 'TOO_LARGE'), missed, size: { count: result.items, limit: result.limit, what: 'items' } };
        return { ...emptyWhy(of, data.asOf, 'CYCLE'), missed, loop: loopOf(result, names) };
    }
    const ok = { ...placed, result };
    const why = readSchedule(ok.input, result).whyItem(workItemId);
    const affected = why.affected;
    return {
        ...emptyWhy(of, data.asOf, why.state),
        finishDate: why.finish === null ? null : dayOf(why.finish),
        missed: why.state === 'NO_DATES' ? passed() : names.missed(workItemId, why.missed),
        ...linksOf(why.steps, ok, names),
        undatedItems: why.state === 'NO_DATES' ? openSubItems(data, workItemId) : 0,
        affected: affected && {
            item: names.ref(affected.id),
            // A parent's walk starts at its own latest sub-item; any other item's leads away from it.
            subItem: why.steps.at(-1)!.id !== workItemId && affected.id === why.steps.at(-1)!.id,
            finishDate: dayOf(affected.finish),
            missed: names.missed(affected.id, affected.missed),
        },
        whatIf:
            asked &&
            tryOut(ok, asked, new Set([workItemId, ...why.steps.map((s) => s.id)]), (p, changed) => {
                const m = measuresOf(p, changed);
                return [m.item(workItemId), ...(affected && affected.id !== workItemId ? [m.item(affected.id)] : []), ...m.milestone(row.milestoneId), ...m.project(row.projectId)];
            }),
    };
}

/** Why a milestone of a project's timeline is late, by its items there. `null` when the milestone is not in it. */
export function explainMilestone(data: TimelineData, milestoneId: string, asked: WhatIfAsked | null = null): WhyLate | null {
    const names = namesOf(data);
    const milestone = names.milestones.get(milestoneId);
    if (!milestone) return null;
    const of = { kind: 'MILESTONE' as const, milestoneId, name: milestone.name, projectKey: names.projects.get(milestone.projectId)!.keyPrefix };
    const ids = milestoneRows(data, milestoneId);
    if (!ids.some((id) => scheduleStatusOf(names.rows.get(id)!.stateCategory) !== 'done')) return emptyWhy(of, data.asOf, 'CLOSED');
    const placed = place(data);
    const { result } = placed;
    const passed = (): WhyMissed[] => passedDeadlines([{ deadline: 'MILESTONE', name: milestone.name, date: milestone.dueDate }], data.asOf, (date) => workingDaysPast(data, date, data.asOf));
    if (!result.ok) {
        const missed = passed();
        if (result.error === 'TOO_LARGE') return { ...emptyWhy(of, data.asOf, 'TOO_LARGE'), missed, size: { count: result.items, limit: result.limit, what: 'items' } };
        return { ...emptyWhy(of, data.asOf, 'CYCLE'), missed, loop: loopOf(result, names) };
    }
    const ok = { ...placed, result };
    const why = readSchedule(ok.input, result).whyMilestone(milestone.dueDate === null ? null : toEpochDay(milestone.dueDate), ids);
    const listed = why.late.slice(0, WHY_LIST_LIMIT);
    return {
        ...emptyWhy(of, data.asOf, why.state),
        finishDate: why.finish === null ? null : dayOf(why.finish),
        missed: why.state === 'NO_DATES' ? passed() : why.late.length === 0 ? [] : [{ deadline: 'MILESTONE', name: milestone.name, date: milestone.dueDate!, days: why.late[0]!.days, passed: milestone.dueDate! < data.asOf }],
        ...linksOf(why.steps, ok, names),
        lateItems:
            why.late.length === 0
                ? null
                : {
                      total: why.late.length,
                      items: listed.map((l) => ({ item: names.ref(l.id), finishDate: dayOf(l.finish), days: l.days })),
                      more: why.late.length - listed.length,
                  },
        undatedItems: why.undated.length,
        whatIf:
            asked &&
            tryOut(ok, asked, new Set(why.steps.map((s) => s.id)), (p, changed) => {
                const m = measuresOf(p, changed);
                return [...m.milestone(milestoneId), ...m.project(milestone.projectId)];
            }),
    };
}
