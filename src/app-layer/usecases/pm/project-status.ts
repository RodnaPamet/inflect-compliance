/**
 * A project's status over a period (Islestone module 7.4a; its roadmap 7.4,
 * "a fixed query finds what changed, slipped or is blocked"): what was done,
 * added, moved out, what slipped and what is blocked, and four risk signals.
 * Code only, no model, so it works in every workspace.
 *
 *   - **No figure is worked out twice.** Done and created are the Analytics
 *     page's reads of the transition record over the same scope and window
 *     (`resolveScope`, `windowCounts`); ages and the team's 85th percentile are
 *     `getDurations`; the critical path is the project's timeline run through
 *     its one engine; capacity is `getWorkload`. What is new is what came in
 *     and went out (`domain/pm/status/changes.ts`) and what slipped (`slips.ts`).
 *   - **Two answers.** `getProjectStatusFacts` is what a report may file or a
 *     model may read, and holds nobody. `getProjectStatus`, for the page, adds
 *     who is over capacity for a person who may see workload. 7.4b and later
 *     ask the first.
 *   - **Now and then.** The lists are of the period; what is blocked, the open
 *     items and the signals about them are of the moment of reading, whatever
 *     the period.
 *   - **Bounds**: a period of at most 366 days (400 `ANALYTICS_RANGE`), at most
 *     20,000 steps in or out and as many moved dates (422 `ANALYTICS_TOO_LARGE`),
 *     never a cut figure. A list names 25 items and counts the rest.
 *
 * Asks `pm_analytics.view` and `pm_work_items.view`; a project the caller does
 * not see is a 404. Writes nothing, and nothing is stored or audited.
 */
import { epochDayOf } from '@/app-layer/domain/pm/analytics/zone';
import { fromEpochDay, toEpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import { countByHow, scopeChangesOf } from '@/app-layer/domain/pm/status/changes';
import { criticalBlockers, longStarted, longStartedLimit, LONG_STARTED_MIN_MEASURED, scopeGrew, weeksOver } from '@/app-layer/domain/pm/status/signals';
import { dueDateOutcome } from '@/app-layer/domain/pm/status/slips';
import { formatKey } from '@/app-layer/domain/pm/work-item-key';
import { assertCanViewAnalytics } from '@/app-layer/policies/pm/analytics';
import { assertCanReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { mayViewWorkload } from '@/app-layer/policies/pm/workload';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { WorkItemRelationRepository } from '@/app-layer/repositories/pm/WorkItemRelationRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import { WorkItemTransitionRepository } from '@/app-layer/repositories/pm/WorkItemTransitionRepository';
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { AppError, notFound } from '@/lib/errors/types';
import { ANALYTICS_FLOW_ITEM_LIMIT } from '@/lib/pm/analytics/types';
import { runInPmReadContext } from '@/lib/pm/db-context';
import {
    STATUS_ADDED_HOW,
    STATUS_BESIDE_LIMIT,
    STATUS_CYCLE_TIME_WEEKS,
    STATUS_LEFT_HOW,
    STATUS_LIST_LIMIT,
    type BlockedStatusItem,
    type CriticalBlockersSignal,
    type DueDateRecord,
    type LongStartedSignal,
    type ProjectStatusFacts,
    type ProjectStatusResponse,
    type StatusItem,
    type StatusLeftHow,
    type StatusList,
    type StatusNotForReports,
} from '@/lib/pm/status/types';
import { computeTimelineSchedule, scheduleStatusOf, TIMELINE_TOO_LARGE, type TimelineData } from '@/lib/pm/work-items/timeline';

import { getDurations, resolveScope, tooLarge, type Scope } from './analytics';
import { getWorkItemTimeline } from './work-item-timeline';
import { getWorkload } from './workload';

/** A period, both days in it. */
export interface StatusPeriod {
    from: string;
    to: string;
}

/** The first of `all` that `as` can name, and how many are left. */
function listOf<T, R>(all: readonly T[], as: (row: T) => R | null, total = all.length): StatusList<R> {
    const items = all.slice(0, STATUS_LIST_LIMIT).flatMap((row) => as(row) ?? []);
    return { total, items, more: total - items.length };
}

function bounded<T>(rows: T[]): T[] {
    if (rows.length > ANALYTICS_FLOW_ITEM_LIMIT) throw tooLarge('items', rows.length, ANALYTICS_FLOW_ITEM_LIMIT);
    return rows;
}

/** `firstMove`: the first change of a due date found in the period, itself a sign that they were being written down. */
async function dueDateRecord(db: PrismaTx, ctx: RequestContext, s: Scope, projectId: string, firstMove: Date | undefined): Promise<DueDateRecord> {
    const { always, before, since: seen } = await WorkItemTransitionRepository.dueDatesRecorded(db, ctx, s.v, projectId, { from: s.start, asOf: s.asOf });
    if (always || before) return { covers: 'WHOLE' };
    const since = firstMove && (!seen || firstMove < seen) ? firstMove : seen;
    return since ? { covers: 'PART', since: fromEpochDay(epochDayOf(since, s.calendar.timeZone)) } : { covers: 'NONE' };
}

async function blockedNow(db: PrismaTx, ctx: RequestContext, s: Scope, projectId: string): Promise<StatusList<BlockedStatusItem>> {
    const rows = await WorkItemRelationRepository.blockedItems(db, ctx, projectId, STATUS_LIST_LIMIT);
    const blockers = Map.groupBy(await WorkItemRelationRepository.openBlockersOf(db, ctx, s.v, rows.map((r) => r.id), STATUS_BESIDE_LIMIT), (b) => b.blockedId);
    return listOf(
        rows,
        (r) => {
            const by = blockers.get(r.id) ?? [];
            const named = by.flatMap(({ blocker: b }): StatusItem[] => (b ? [{ workItemId: b.id, key: formatKey(b.keyPrefix, b.number), title: b.title }] : []));
            const { total, hidden } = by[0] ?? { total: 0, hidden: 0 };
            return {
                workItemId: r.id,
                key: formatKey(r.keyPrefix, r.number),
                title: r.title,
                dueDate: r.dueDate ? fromEpochDay(toEpochDay(r.dueDate)) : null,
                blockers: named,
                moreBlockers: total - hidden - named.length,
                hiddenBlockers: hidden,
            };
        },
        rows[0]?.total ?? 0,
    );
}

/** What the record and the items say of the project, in one transaction. */
async function readProject(ctx: RequestContext, projectId: string, period: StatusPeriod, now: Date) {
    return runInPmReadContext(ctx, async (db) => {
        const s = await resolveScope(db, ctx, { projectId, ...period }, now, { allCalendars: false });
        const project = await ProjectRepository.getVisible(db, ctx, s.v, projectId);
        if (!project) throw notFound('Project not found');
        const window = { from: s.start, to: s.end, asOf: s.asOf };
        const take = ANALYTICS_FLOW_ITEM_LIMIT + 1;

        const { done: doneTotal } = await WorkItemTransitionRepository.windowCounts(db, ctx, s.record, window);
        const done = await WorkItemTransitionRepository.completionDurations(db, ctx, s.record, window, STATUS_LIST_LIMIT);
        const { added, left } = scopeChangesOf(bounded(await WorkItemTransitionRepository.projectPlaceChanges(db, ctx, projectId, window, take)));
        const moves = bounded(await WorkItemTransitionRepository.dueDateMoves(db, ctx, projectId, window, take));
        const day = (d: Date | null) => (d === null ? null : toEpochDay(d));
        const due = dueDateOutcome(moves.map((m) => ({ workItemId: m.workItemId, from: day(m.from), after: day(m.after) })), s.calendar.compiled);
        const byCategory = await WorkItemRepository.countsByCategory(db, ctx, s.v, { projectId, includeArchived: true }, null);

        // A deleted item is counted and never named: only whoever may restore it sees it.
        const stillThere = left.flatMap((l) => (l.how === 'DELETED' ? [] : [{ ...l, how: l.how as Exclude<StatusLeftHow, 'DELETED'> }]));
        const shown = [done, added, stillThere, due.slipped, due.undated].flatMap((rows) => rows.slice(0, STATUS_LIST_LIMIT).map((r) => r.workItemId));
        const names = new Map((await WorkItemRepository.keyTitlesByIds(db, ctx, s.v, [...new Set(shown)])).map((w) => [w.id, w]));
        const named = <T>(id: string, rest: T): (StatusItem & T) | null => {
            const w = names.get(id);
            return w ? { workItemId: id, key: formatKey(w.keyPrefix, w.number), title: w.title, ...rest } : null;
        };
        const on = (at: Date) => fromEpochDay(epochDayOf(at, s.calendar.timeZone));

        return {
            teamId: project.teamId,
            facts: {
                project: { id: project.id, key: project.keyPrefix, name: project.name },
                period: { from: s.frame.from, to: s.frame.to, asOf: s.frame.asOf, timeZone: s.frame.timeZone },
                openNow: byCategory.BACKLOG + byCategory.UNSTARTED + byCategory.STARTED,
                done: listOf(done, (r) => named(r.workItemId, { on: on(r.completedAt) }), doneTotal),
                added: { ...listOf(added, (a) => named(a.workItemId, { how: a.how, on: on(a.at) })), byHow: countByHow(STATUS_ADDED_HOW, added) },
                left: { ...listOf(stillThere, (l) => named(l.workItemId, { how: l.how, on: on(l.at) })), total: left.length, byHow: countByHow(STATUS_LEFT_HOW, left) },
                slipped: {
                    ...listOf(due.slipped, (d) => named(d.workItemId, { from: fromEpochDay(d.from), to: fromEpochDay(d.to), workingDays: d.workingDays })),
                    record: await dueDateRecord(db, ctx, s, projectId, moves[0]?.at),
                    undated: listOf(due.undated, (d) => named(d.workItemId, { from: fromEpochDay(d.from) })),
                    earlier: due.earlier,
                },
                blocked: await blockedNow(db, ctx, s, projectId),
            } satisfies Omit<ProjectStatusFacts, 'signals'>,
        };
    });
}

/** Started for longer than 85 of 100 items this team finished took: both figures are the Analytics page's own. */
async function longStartedSignal(ctx: RequestContext, project: { id: string; teamId: string }, today: string, now: Date): Promise<LongStartedSignal> {
    const history = { from: fromEpochDay(toEpochDay(today) - 7 * STATUS_CYCLE_TIME_WEEKS + 1), to: today };
    const { cycleTime } = await getDurations(ctx, { teamId: project.teamId, ...history }, now);
    const limit = longStartedLimit(cycleTime);
    // An item's age does not depend on the window, so the shortest one is asked. The oldest 2,000 items are read.
    const { age } = await getDurations(ctx, { projectId: project.id, from: today, to: today, includeArchived: true }, now);
    const over = longStarted(age, limit);
    return {
        raised: over.length > 0,
        limit,
        history: { ...history, measured: cycleTime.count, needed: LONG_STARTED_MIN_MEASURED },
        items: listOf(over, ({ workItemId, key, title, startedOn, age: days }) => ({ workItemId, key, title, startedOn, age: days })),
    };
}

/** The timeline of the whole project, or null when it holds more than one shows. */
async function timelineOf(ctx: RequestContext, projectId: string): Promise<TimelineData | null> {
    try {
        return await getWorkItemTimeline(ctx, { projectId, includeArchived: true });
    } catch (err) {
        if (err instanceof AppError && err.code === TIMELINE_TOO_LARGE) return null;
        throw err;
    }
}

async function criticalBlockersSignal(ctx: RequestContext, projectId: string): Promise<CriticalBlockersSignal> {
    const none = (schedule: CriticalBlockersSignal['schedule']): CriticalBlockersSignal => ({ raised: false, schedule, items: { total: 0, items: [], more: 0 } });
    const timeline = await timelineOf(ctx, projectId);
    if (!timeline) return none('TOO_LARGE');
    const schedule = computeTimelineSchedule(timeline);
    if (!schedule.ok) return none(schedule.error);
    const rows = new Map(timeline.rows.map((r) => [r.id, r]));
    const open = timeline.rows.filter((r) => !r.context && ['open', 'started'].includes(scheduleStatusOf(r.stateCategory) ?? ''));
    const blockers = criticalBlockers(schedule, new Set(open.map((r) => r.id)));
    if (!blockers) return none('NO_DATES');
    const named = (id: string): StatusItem => ({ workItemId: id, key: rows.get(id)!.key, title: rows.get(id)!.title });
    return {
        raised: blockers.length > 0,
        schedule: 'KNOWN',
        items: listOf(blockers, (b) => ({
            ...named(b.id),
            lateDays: b.lateDays,
            holdsUp: b.holdsUp.slice(0, STATUS_BESIDE_LIMIT).map(named),
            moreHeldUp: Math.max(0, b.holdsUp.length - STATUS_BESIDE_LIMIT),
        })),
    };
}

/** What happened in a project in a period and what puts it at risk now, with nobody in it: what a report may file and a model may read. */
export async function getProjectStatusFacts(ctx: RequestContext, projectId: string, period: StatusPeriod, now: Date = new Date()): Promise<ProjectStatusFacts> {
    await assertCanViewAnalytics(ctx);
    await assertCanReadWorkItems(ctx);
    const { teamId, facts } = await readProject(ctx, projectId, period, now);
    const [added, done, left] = [facts.added.total, facts.done.total, facts.left.total];
    return {
        ...facts,
        signals: {
            longStarted: await longStartedSignal(ctx, { id: projectId, teamId }, facts.period.asOf, now),
            criticalBlockers: await criticalBlockersSignal(ctx, projectId),
            scopeGrowth: { raised: scopeGrew(added, done), added, done, left },
        },
    };
}

/** The people with work on the project who are over capacity in some week, as the Workload page filtered to them says. */
async function overCapacity(ctx: RequestContext, projectId: string): Promise<StatusNotForReports> {
    try {
        const { weeks, people } = await getWorkload(ctx, { projectId, over: 'true' });
        return { known: true, overCapacity: listOf(people, (p) => ({ userId: p.userId, name: p.name, weeks: weeksOver(weeks, p.over) })) };
    } catch (err) {
        if (err instanceof AppError && err.code === 'WORKLOAD_TOO_LARGE') return { known: false, overCapacity: { total: 0, items: [], more: 0 } };
        throw err;
    }
}

/** The Status page's read: the facts, and beside them what only a person who may see workload is shown. */
export async function getProjectStatus(ctx: RequestContext, projectId: string, period: StatusPeriod, now: Date = new Date()): Promise<ProjectStatusResponse> {
    const facts = await getProjectStatusFacts(ctx, projectId, period, now);
    // An API key, an agent or a job is told nothing of anybody, whatever keys it holds.
    if (!mayViewWorkload(ctx) || !isPersonContext(ctx)) return { facts };
    return { facts, notForReports: await overCapacity(ctx, projectId) };
}
