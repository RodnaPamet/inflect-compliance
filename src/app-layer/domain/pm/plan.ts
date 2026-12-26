/**
 * A proposed plan, drawn from what an agent sends (Islestone module 7.1a; its
 * roadmap 7.1). Pure: plain data in, plain data out.
 *
 *   - {@link drawPlan} reads the keys, the tree, the milestones and the links,
 *     and puts the items in the order the plan is stored, shown and made in.
 *   - {@link layOutPlan} gives every item its dates. An agent sends an order
 *     and lengths, never a date. Each item asks to start on the plan's first day
 *     and to take its length, and the module's one schedule engine
 *     (`schedule/engine.ts`) puts it after what it waits for, on the team's
 *     working days, and says what misses a deadline. No rule of a schedule is
 *     written here a second time: a circle of links, and a link between an item
 *     and its own sub-item, are what the engine finds.
 *
 * A fault names the item by the agent's own key and says what to do about it.
 * Every fault found is returned, because sending a plan again is dear.
 */
import { MILESTONE_NAME_MAX } from '@/app-layer/schemas/pm/milestone.schemas';
import type { PlanRequestItem } from '@/lib/pm/plan/request';
import { PLAN_LIMITS, type PlanProposal, type PlanWarning } from '@/lib/pm/plan/types';

import { addWorkingDays, compileCalendar, fromEpochDay, nextWorkingDay, type CalendarSpec, type EpochDay } from './schedule/calendar';
import { computeSchedule } from './schedule/engine';

export interface PlanFault {
    /** The agent's key of the item or the milestone at fault; null for the plan itself. */
    readonly key: string | null;
    readonly says: string;
}

type RequestedItem = PlanRequestItem['items'][number];

export interface DrawnItem {
    readonly key: string;
    readonly asked: RequestedItem;
    /** Positions in the drawn plan. */
    readonly parent: number | null;
    readonly milestone: number | null;
    readonly waitsFor: readonly number[];
    /** Null for one that takes its dates from its sub-items. */
    readonly days: number | null;
}

/** Letters, digits, `-` and `_`, as a process map's step keys are. */
const KEY = /^[A-Za-z0-9_-]{1,40}$/;
const QUOTED = 40;
const quoted = (text: string) => `"${text.length > QUOTED ? `${text.slice(0, QUOTED)}…` : text}"`;
const listed = (keys: readonly string[], most = 12) => (keys.length > most ? `${keys.slice(0, most).join(', ')} and ${keys.length - most} more` : keys.join(', '));

/** The keys of a list, each usable and used once. */
function readKeys(keys: readonly string[], what: 'item' | 'milestone', faults: PlanFault[]): ReadonlySet<string> {
    const seen = new Set<string>();
    const twice = new Set<string>();
    for (const key of keys) {
        if (!KEY.test(key)) faults.push({ key: null, says: `${quoted(key)} cannot be a key: use letters, digits, - and _, at most 40 of them.` });
        else if (seen.has(key)) twice.add(key);
        seen.add(key);
    }
    for (const key of twice) faults.push({ key, says: `two ${what}s have this key; give each its own.` });
    return seen;
}

function checkText(key: string | null, what: string, text: string, most: number, faults: PlanFault[]): void {
    if (!text) faults.push({ key, says: `${what} is empty.` });
    else if (text.length > most) faults.push({ key, says: `${what} has ${text.length} characters; the most is ${most}.` });
}

function checkSizes(plan: PlanRequestItem, faults: PlanFault[]): void {
    const { items, milestones = [], assumptions = [], openQuestions = [], reliedOn = [] } = plan;
    const links = items.reduce((sum, i) => sum + new Set(i.waitsFor ?? []).size, 0);
    for (const [what, count, most] of [
        ['work items', items.length, PLAN_LIMITS.items],
        ['milestones', milestones.length, PLAN_LIMITS.milestones],
        ['waitsFor links', links, PLAN_LIMITS.links],
        ['assumptions', assumptions.length, PLAN_LIMITS.notes],
        ['open questions', openQuestions.length, PLAN_LIMITS.notes],
        ['reliedOn entries', reliedOn.length, PLAN_LIMITS.reliedOn],
    ] as const) {
        if (count > most) faults.push({ key: null, says: `the plan has ${count} ${what}; the most is ${most}.` });
    }
    checkText(null, "the plan's title", plan.title, PLAN_LIMITS.titleLength, faults);
    for (const m of milestones) checkText(m.key, 'its name', m.name, MILESTONE_NAME_MAX, faults);
    for (const i of items) {
        checkText(i.key, 'its title', i.title, PLAN_LIMITS.titleLength, faults);
        if (i.description) checkText(i.key, 'its description', i.description, PLAN_LIMITS.descriptionLength, faults);
        if ((i.labels?.length ?? 0) > PLAN_LIMITS.labelsPerItem) faults.push({ key: i.key, says: `it has ${i.labels!.length} labels; the most is ${PLAN_LIMITS.labelsPerItem}.` });
    }
    for (const note of assumptions) checkText(null, 'an assumption', note, PLAN_LIMITS.noteLength, faults);
    for (const note of openQuestions) checkText(null, 'an open question', note, PLAN_LIMITS.noteLength, faults);
    const texts = [plan.title, ...milestones.map((m) => m.name), ...items.flatMap((i) => [i.title, i.description ?? '']), ...assumptions, ...openQuestions];
    const length = texts.reduce((sum, t) => sum + t.length, 0);
    if (length > PLAN_LIMITS.textLength) {
        faults.push({ key: null, says: `the plan's texts have ${length} characters together; the most is ${PLAN_LIMITS.textLength}. Shorten the descriptions.` });
    }
}

function lengthOf(item: RequestedItem, holds: boolean, faults: PlanFault[]): number | null {
    if (holds) return null;
    const { days } = item;
    if (days === null || days === undefined || !Number.isInteger(days) || days < 1 || days > PLAN_LIMITS.days) {
        faults.push({ key: item.key, says: `it needs days, its length in whole working days from 1 to ${PLAN_LIMITS.days}.` });
        return null;
    }
    return days;
}

/**
 * The plan's items in their final order: milestone by milestone, those of no
 * milestone last, each parent before its sub-items, otherwise as sent. Null
 * where the tree cannot be read; `faults` then says why.
 */
export function drawPlan(plan: PlanRequestItem): { items: readonly DrawnItem[] | null; faults: readonly PlanFault[] } {
    const faults: PlanFault[] = [];
    checkSizes(plan, faults);
    const milestones = plan.milestones ?? [];
    const milestoneKeys = readKeys(milestones.map((m) => m.key), 'milestone', faults);
    const itemKeys = readKeys(plan.items.map((i) => i.key), 'item', faults);
    let broken = itemKeys.size < plan.items.length || milestoneKeys.size < milestones.length;

    const under = new Map<string, RequestedItem[]>();
    const roots: RequestedItem[] = [];
    for (const item of plan.items) {
        if (!item.parent) roots.push(item);
        else if (itemKeys.has(item.parent)) under.set(item.parent, [...(under.get(item.parent) ?? []), item]);
        else {
            faults.push({ key: item.key, says: `its parent ${quoted(item.parent)} is not an item of the plan.` });
            broken = true;
        }
        if (item.milestone && !milestoneKeys.has(item.milestone)) {
            faults.push({ key: item.key, says: `its milestone ${quoted(item.milestone)} is not a milestone of the plan.` });
            broken = true;
        }
        const missing = [...new Set(item.waitsFor ?? [])].filter((key) => !itemKeys.has(key));
        if (missing.length > 0) {
            faults.push({ key: item.key, says: `it waits for ${listed(missing.map(quoted))}, which ${missing.length === 1 ? 'is not an item' : 'are not items'} of the plan.` });
            broken = true;
        }
    }
    if (broken) return { items: null, faults };

    const order: Array<{ item: RequestedItem; parent: string | null; milestone: string | null }> = [];
    const place = (item: RequestedItem, parent: string | null, milestone: string | null, level: number) => {
        if (level === PLAN_LIMITS.levels + 1) faults.push({ key: item.key, says: `it is ${level} levels deep; a plan has at most ${PLAN_LIMITS.levels}.` });
        if (parent !== null && item.milestone && item.milestone !== milestone) {
            faults.push({ key: item.key, says: `a sub-item has its parent's milestone; name ${item.milestone} on the item at the top.` });
        }
        order.push({ item, parent, milestone });
        for (const child of under.get(item.key) ?? []) place(child, item.key, milestone, level + 1);
    };
    for (const key of [...milestones.map((m) => m.key), null]) {
        const aiming = roots.filter((r) => (r.milestone || null) === key);
        if (key !== null && aiming.length === 0) faults.push({ key, says: 'no item aims at this milestone; name it on an item, or leave it out.' });
        for (const root of aiming) place(root, null, key, 1);
    }
    if (order.length < plan.items.length) {
        // Whatever no root leads to stands beneath itself.
        const placed = new Set(order.map((o) => o.item.key));
        faults.push({ key: null, says: `${listed(plan.items.filter((i) => !placed.has(i.key)).map((i) => i.key))} stand beneath each other in a circle of parents. Take one parent out.` });
        return { items: null, faults };
    }

    const at = new Map(order.map((o, i) => [o.item.key, i]));
    const aims = new Map(milestones.map((m, i) => [m.key, i]));
    const items = order.map(({ item, parent, milestone }): DrawnItem => ({
        key: item.key,
        asked: item,
        parent: parent === null ? null : at.get(parent)!,
        milestone: milestone === null ? null : aims.get(milestone)!,
        waitsFor: [...new Set(item.waitsFor ?? [])].map((key) => at.get(key)!).sort((a, b) => a - b),
        days: lengthOf(item, under.has(item.key), faults),
    }));
    return { items, faults };
}

/** What a plan is laid out on. */
export interface PlanSetting {
    /** The first day work may start; a day off gives the working day after it. */
    readonly from: EpochDay;
    readonly calendar: CalendarSpec;
    /** The project's own due date. */
    readonly projectDue: EpochDay | null;
    /** The due date of each milestone the project has already; null for a new one, or one without. */
    readonly milestoneDue: readonly (EpochDay | null)[];
    readonly wishedFinish: EpochDay | null;
}

export type PlanLayout =
    | { readonly ok: true; readonly start: EpochDay; readonly finish: EpochDay; readonly items: ReadonlyArray<{ start: EpochDay; finish: EpochDay }>; readonly warnings: readonly PlanWarning[] }
    | { readonly ok: false; readonly faults: readonly PlanFault[] };

/** The engine sorts by id, so an item's id keeps its place. */
const idOf = (at: number) => String(at).padStart(4, '0');

/** Every item's dates: as soon as what it waits for allows, for as long as it takes. */
export function layOutPlan(items: ReadonlyArray<Pick<DrawnItem, 'key' | 'parent' | 'milestone' | 'waitsFor' | 'days'>>, on: PlanSetting): PlanLayout {
    const calendar = compileCalendar(on.calendar);
    const from = nextWorkingDay(calendar, on.from);
    const keyOf = (id: string) => items[Number(id)]!.key;
    const schedule = computeSchedule({
        asOf: from,
        calendars: [on.calendar],
        items: items.map((item, at) => ({
            id: idOf(at),
            calendarId: on.calendar.id,
            parentId: item.parent === null ? null : idOf(item.parent),
            plannedStart: item.days === null ? null : from,
            plannedFinish: item.days === null ? null : addWorkingDays(calendar, from, item.days - 1),
            status: 'open' as const,
            actualStart: null,
            actualFinish: null,
            milestoneDue: item.milestone === null ? null : (on.milestoneDue[item.milestone] ?? null),
            projectDue: on.projectDue,
        })),
        edges: items.flatMap((item, at) => item.waitsFor.map((other) => ({ from: idOf(other), to: idOf(at) }))),
    });
    if (!schedule.ok) {
        const circle = schedule.error === 'CYCLE' ? listed(schedule.cycle.map(keyOf)) : 'The items';
        return { ok: false, faults: [{ key: null, says: `${circle} wait for each other in a circle. Take one waitsFor out; a link of an item with sub-items holds for each of them.` }] };
    }
    const faults = schedule.warnings
        .filter((w) => w.code === 'EDGE_INSIDE_SUMMARY')
        .flatMap((w) => w.ids)
        .map((pair): PlanFault => {
            const [first, then] = pair.split('>').map((id) => keyOf(id)) as [string, string];
            return { key: then, says: `it waits for ${first}, and one of the two stands beneath the other. Leave that link out.` };
        });
    if (schedule.finish > from + PLAN_LIMITS.yearsAhead * 366) {
        faults.push({ key: null, says: `the plan would finish on ${fromEpochDay(schedule.finish)}, more than ${PLAN_LIMITS.yearsAhead} years ahead. Shorten it.` });
    }
    if (faults.length > 0) return { ok: false, faults };

    // By id, and an item's id is its place.
    const dated = schedule.items.map((i) => ({ start: i.earliestStart, finish: i.earliestFinish }));
    const work = schedule.items.flatMap((i, at) => (i.summary ? [] : [{ at, finish: i.earliestFinish, conflicts: i.conflicts }]));
    const warnings: PlanWarning[] = [];
    const warn = (code: PlanWarning['code'], due: EpochDay | null, late: readonly number[], milestone: number | null = null) => {
        if (due !== null && late.length > 0) warnings.push({ code, date: fromEpochDay(due), items: [...late], milestone });
    };
    warn('AFTER_WISHED_FINISH', on.wishedFinish, work.filter((w) => on.wishedFinish !== null && w.finish > on.wishedFinish).map((w) => w.at));
    warn('AFTER_PROJECT_DUE', on.projectDue, work.filter((w) => w.conflicts.includes('MISSES_PROJECT_DUE_DATE')).map((w) => w.at));
    on.milestoneDue.forEach((due, m) =>
        warn('AFTER_MILESTONE_DUE', due, work.filter((w) => items[w.at]!.milestone === m && w.conflicts.includes('MISSES_MILESTONE_DUE_DATE')).map((w) => w.at), m),
    );
    return { ok: true, start: Math.min(...dated.map((d) => d.start)), finish: schedule.finish, items: dated, warnings };
}

/**
 * A due date that work of a stored plan now ends after and that its warnings do
 * not name: the project's (`milestone` is null) or a milestone's, by its position.
 * `due` holds the days as they are now.
 */
export function missedSinceProposed(
    plan: Pick<PlanProposal, 'items' | 'warnings'>,
    due: { readonly project: string | null; readonly milestones: ReadonlyArray<string | null> },
): { date: string; milestone: number | null } | null {
    const parents = new Set(plan.items.map((i) => i.parent));
    const work = plan.items.filter((_, at) => !parents.has(at));
    const told = (date: string, milestone: number | null) => plan.warnings.some((w) => w.code !== 'AFTER_WISHED_FINISH' && w.milestone === milestone && w.date === date);
    const days = [{ date: due.project, milestone: null }, ...due.milestones.map((date, milestone) => ({ date, milestone }))];
    for (const { date, milestone } of days) {
        if (date === null || told(date, milestone)) continue;
        if (work.some((i) => (milestone === null || i.milestone === milestone) && i.dueDate > date)) return { date, milestone };
    }
    return null;
}
