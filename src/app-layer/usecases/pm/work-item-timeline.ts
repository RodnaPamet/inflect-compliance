/**
 * The PM module's timeline read (Islestone module A15; Islestone's
 * `usecases/work-item-timeline.ts`, same licensor; its ADR 0010 and owner
 * decisions 184 to 198 and 418): the items the list's filters select, the
 * blocks relations that touch them, the working calendars they count on and
 * their deadlines: the scheduling engine's whole input, and nothing of its
 * result. The browser computes the schedule from it with the same module
 * (`computeTimelineSchedule`, decision 418); it is never stored (184).
 *
 *   - **At most 5,000 items** (decision 196). A larger scope is a 422
 *     `TIMELINE_TOO_LARGE` carrying the count; never a cut-off list. So is a
 *     scope whose relations pass `TIMELINE_EDGE_LIMIT`.
 *   - **The list's own `where`** (`resolveListFiltersInTx`,
 *     `WorkItemRepository._buildWhere`), so a timeline and a list with the
 *     same filters hold the same items.
 *   - **A relation's other end** outside the scope is a context row when the
 *     caller sees it (live, in a project it sees), at most 500, in id order;
 *     one it cannot see is dropped and counted (`hiddenDependencies`), never
 *     named. Past 500 context rows the rest are counted
 *     (`omittedContextRows`) and their relations left out.
 *   - **Calendars** come from `resolveWorkingCalendars`; "today" is today in
 *     the workspace calendar's zone (decision 191), and an item's actual
 *     dates are read in its own calendar's zone (decision 187).
 *
 * Reads only, never audited; no description, comment or field value is read.
 */
import { fromEpochDay, todayIn } from '@/app-layer/domain/pm/schedule/calendar';
import { formatKey } from '@/app-layer/domain/pm/work-item-key';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { MilestoneRepository } from '@/app-layer/repositories/pm/MilestoneRepository';
import { WorkItemRelationRepository } from '@/app-layer/repositories/pm/WorkItemRelationRepository';
import { WorkItemRepository, type WorkItemTimelineRow } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import { AppError } from '@/lib/errors/types';
import { todayClock } from '@/lib/pm/clock';
import { runInPmReadContext } from '@/lib/pm/db-context';
import {
    TIMELINE_CONTEXT_LIMIT,
    TIMELINE_EDGE_LIMIT,
    TIMELINE_ITEM_LIMIT,
    TIMELINE_TOO_LARGE,
    type TimelineData,
    type TimelineEdge,
    type TimelineProject,
    type TimelineRow,
    type TimelineTooLargeDetails,
} from '@/lib/pm/work-items/timeline';

import { assertMayFilterByGoals, resolveListFiltersInTx, type ListWorkItemsQuery } from './work-item';
import { dateOnly } from './work-item-shared';
import { resolveWorkingCalendars, type WorkingCalendarSet } from './working-calendar';

/** The timeline's query: the list's filters (its order, cursor and page size do not apply). */
export type TimelineQuery = Omit<ListWorkItemsQuery, 'order' | 'dir' | 'cursor' | 'limit'>;

function tooManyItems(count: number): AppError {
    const details: TimelineTooLargeDetails = { reason: TIMELINE_TOO_LARGE, count, limit: TIMELINE_ITEM_LIMIT, what: 'items' };
    return new AppError(`This timeline would show ${count} items; it shows at most ${TIMELINE_ITEM_LIMIT}. Narrow the filter.`, TIMELINE_TOO_LARGE, 422, true, details);
}

function tooManyRelations(count: number): AppError {
    const details: TimelineTooLargeDetails = { reason: TIMELINE_TOO_LARGE, count, limit: TIMELINE_EDGE_LIMIT, what: 'relations' };
    return new AppError(`This timeline's items have ${count} blocks relations; it reads at most ${TIMELINE_EDGE_LIMIT}. Narrow the filter.`, TIMELINE_TOO_LARGE, 422, true, details);
}

function rowOf(r: WorkItemTimelineRow, calendars: WorkingCalendarSet, context: boolean): TimelineRow {
    const cal = calendars.forTeam(r.teamId);
    return {
        id: r.id,
        key: formatKey(r.project.keyPrefix, r.number),
        title: r.title,
        projectId: r.projectId,
        teamId: r.teamId,
        typeId: r.typeId,
        stateCategory: r.stateCategory,
        assigneeId: r.assigneeId,
        parentId: r.parentId,
        sortKey: r.sortKey,
        startDate: dateOnly(r.startDate),
        dueDate: dateOnly(r.dueDate),
        actualStart: r.startedAt ? fromEpochDay(todayIn(cal.timeZone, r.startedAt)) : null,
        actualFinish: r.completedAt ? fromEpochDay(todayIn(cal.timeZone, r.completedAt)) : null,
        milestoneId: r.milestoneId,
        calendarId: cal.id,
        version: r.version,
        context,
    };
}

export async function getWorkItemTimeline(ctx: RequestContext, query: TimelineQuery = {}): Promise<TimelineData> {
    await assertCanReadWorkItems(ctx);
    await assertMayFilterByGoals(ctx, query);
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const { listFilters, keyHit } = await resolveListFiltersInTx(db, ctx, v, query);

        // 1. The scope, one past the limit to know it is over it.
        const scope = await WorkItemRepository.listForTimeline(db, ctx, v, listFilters, { take: TIMELINE_ITEM_LIMIT + 1, keyHit });
        if (scope.length > TIMELINE_ITEM_LIMIT) throw tooManyItems(await WorkItemRepository.countForTimeline(db, ctx, v, listFilters, keyHit));
        const inScope = new Set(scope.map((r) => r.id));

        // 2. Blocks relations with either end in the scope.
        const relations = await WorkItemRelationRepository.blocksTouching(db, ctx, [...inScope], TIMELINE_EDGE_LIMIT + 1);
        if (relations.length > TIMELINE_EDGE_LIMIT) throw tooManyRelations(await WorkItemRelationRepository.countBlocksTouching(db, ctx, [...inScope]));

        // 3. Ends outside the scope: context rows when visible, else counted.
        const outside = [...new Set(relations.flatMap((e) => [e.fromId, e.toId]).filter((id) => !inScope.has(id)))];
        const visibleOutside = await WorkItemRelationRepository.visibleIds(db, ctx, v, outside);
        const contextIds = [...visibleOutside].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        const context = await WorkItemRepository.timelineContextRows(db, ctx, v, contextIds, TIMELINE_CONTEXT_LIMIT);
        const shown = new Set([...inScope, ...context.map((r) => r.id)]);
        let hiddenDependencies = 0;
        const edges: TimelineEdge[] = [];
        for (const e of relations) {
            const hidden = [e.fromId, e.toId].some((id) => !inScope.has(id) && !visibleOutside.has(id));
            if (hidden) hiddenDependencies++;
            else if (shown.has(e.fromId) && shown.has(e.toId)) edges.push({ id: e.id, fromId: e.fromId, toId: e.toId });
        }

        // 4. Calendars, deadlines and today.
        const all = [...scope, ...context];
        const calendars = await resolveWorkingCalendars(db, ctx, [...new Set(all.map((r) => r.teamId))]);
        const teamOfCalendar = new Map(all.map((r) => [calendars.forTeam(r.teamId).id, r.teamId] as const));
        const projects = new Map<string, TimelineProject>();
        for (const r of all) {
            if (projects.has(r.projectId)) continue;
            projects.set(r.projectId, {
                id: r.projectId,
                name: r.project.name,
                keyPrefix: r.project.keyPrefix,
                dueDate: dateOnly(r.project.dueDate),
                archived: r.project.archivedAt !== null,
            });
        }
        const milestones = await MilestoneRepository.listForProjects(db, ctx, [...projects.keys()]);

        // The read alone (decision 418): the browser runs the engine over it.
        return {
            asOf: fromEpochDay(todayIn(calendars.workspace.timeZone, todayClock(calendars.workspace.timeZone))),
            rows: [...scope.map((r) => rowOf(r, calendars, false)), ...context.map((r) => rowOf(r, calendars, true))],
            edges,
            calendars: calendars.all().map((c) => ({
                id: c.id,
                teamId: c.id === calendars.workspace.id ? null : (teamOfCalendar.get(c.id) ?? null),
                timeZone: c.timeZone,
                workingWeekdays: [...c.spec.workingWeekdays],
                holidays: c.spec.holidays.map((h) => fromEpochDay(h)),
            })),
            milestones: milestones.map((m) => ({ id: m.id, projectId: m.projectId, name: m.name, dueDate: dateOnly(m.dueDate) })),
            projects: [...projects.values()],
            hiddenDependencies,
            omittedContextRows: visibleOutside.size - context.length,
        };
    });
}

/** A project's whole timeline, its archived items with it (they still block): what its Status page (7.4a) and "Why late" (7.5a) reason over. The refusal's details, not a refusal, when it holds more than one shows. */
export async function getProjectTimeline(ctx: RequestContext, projectId: string): Promise<{ timeline: TimelineData } | { tooLarge: TimelineTooLargeDetails }> {
    try {
        return { timeline: await getWorkItemTimeline(ctx, { projectId, includeArchived: true }) };
    } catch (err) {
        if (err instanceof AppError && err.code === TIMELINE_TOO_LARGE) return { tooLarge: err.details as TimelineTooLargeDetails };
        throw err;
    }
}
