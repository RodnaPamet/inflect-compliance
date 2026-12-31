/**
 * "Why is this late?" and "What if" (roadmap 7.5a): the project's timeline
 * read, the one engine over it, and the walk back over the engine's answer
 * (`lib/pm/work-items/why-late.ts`, `domain/pm/schedule/why.ts`). Nothing here
 * computes a date, calls a model or writes a row; a "what if" lives as long as
 * its request.
 *
 *   - **The timeline's own read** (`getWorkItemTimeline`), its permission
 *     checks, its visibility and its limits with it: the module gate and
 *     `pm_work_items.view`, for a milestone `pm_projects.view` too, a person or
 *     an API key, each over the projects it sees. What the caller does not see
 *     is a 404. Archived items are read with the others, since they still
 *     block, as on the project's Status page (7.4a).
 *   - **A closed item** is answered before that read; it has nothing to be late
 *     for.
 *   - **A blocker the caller may not see** is counted for the items of the
 *     chain, and never named: that the dates leave it out is part of the
 *     answer. Someone who sees every project has none, and is not asked for.
 *   - **Too large, or a loop,** is an answer and not an error: the panel is one
 *     part of a page that works without it.
 */
import { fromEpochDay, toEpochDay, todayIn, workingDaysInclusive } from '@/app-layer/domain/pm/schedule/calendar';
import { formatKey } from '@/app-layer/domain/pm/work-item-key';
import { assertCanReadMilestones } from '@/app-layer/policies/pm/milestone';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { MilestoneRepository } from '@/app-layer/repositories/pm/MilestoneRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { WorkItemRelationRepository } from '@/app-layer/repositories/pm/WorkItemRelationRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import { badRequest, notFound } from '@/lib/errors/types';
import { todayClock } from '@/lib/pm/clock';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { scheduleStatusOf, type TimelineData } from '@/lib/pm/work-items/timeline';
import {
    countHiddenFor,
    emptyWhy,
    explainItem,
    explainMilestone,
    passedDeadlines,
    WhatIfRefused,
    withHiddenBlockers,
    type WhatIfAsked,
    type WhyLate,
} from '@/lib/pm/work-items/why-late';

import { dateOnly } from './work-item-shared';
import { getProjectTimeline } from './work-item-timeline';
import { resolveWorkingCalendars, type ResolvedCalendar } from './working-calendar';

const todayOf = (workspace: ResolvedCalendar): string => fromEpochDay(todayIn(workspace.timeZone, todayClock(workspace.timeZone)));

/** The answer out of the project's timeline, or, when that is too large to read, what can be said without it. */
async function explain(
    ctx: RequestContext,
    projectId: string,
    of: WhyLate['of'],
    deadlines: Parameters<typeof passedDeadlines>[0],
    workspace: ResolvedCalendar,
    from: (timeline: TimelineData) => WhyLate | null,
): Promise<WhyLate | null> {
    const read = await getProjectTimeline(ctx, projectId);
    if ('tooLarge' in read) {
        const asOf = todayOf(workspace);
        const { count, limit, what } = read.tooLarge;
        const past = (date: string) => workingDaysInclusive(workspace.compiled, toEpochDay(date) + 1, toEpochDay(asOf));
        return { ...emptyWhy(of, asOf, 'TOO_LARGE'), missed: passedDeadlines(deadlines, asOf, past), size: { count, limit, what } };
    }
    let why: WhyLate | null;
    try {
        why = from(read.timeline);
    } catch (err) {
        if (!(err instanceof WhatIfRefused)) throw err;
        if (err.why === 'NOT_IN_CHAIN') throw badRequest('Choose the item itself or one that holds it up.');
        throw badRequest('That would change nothing for this item.');
    }
    if (why === null) return null;
    const ids = countHiddenFor(read.timeline, why);
    const hidden = await runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        if (v.kind === 'ALL') return [];
        return WorkItemRelationRepository.openBlockersOf(db, ctx, v, ids, 1);
    });
    return withHiddenBlockers(read.timeline, why, new Map(hidden.map((h) => [h.blockedId, h.hidden])));
}

/** Why one work item is late or will be, and, when asked, what a change of one item's dates would do. */
export async function getWhyItemLate(ctx: RequestContext, workItemId: string, whatIf: WhatIfAsked | null = null): Promise<WhyLate> {
    await assertCanReadWorkItems(ctx);
    const { row, milestone, workspace } = await runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const [found] = await WorkItemRepository.timelineContextRows(db, ctx, v, [workItemId], 1);
        if (!found) throw notFound('Work item not found');
        return {
            row: found,
            milestone: found.milestoneId ? await MilestoneRepository.getById(db, ctx, found.milestoneId) : null,
            workspace: (await resolveWorkingCalendars(db, ctx, [])).workspace,
        };
    });
    const of = { kind: 'ITEM' as const, item: { workItemId: row.id, key: formatKey(row.project.keyPrefix, row.number), title: row.title, otherProject: false } };
    const status = scheduleStatusOf(row.stateCategory);
    if (status === null || status === 'done') return emptyWhy(of, todayOf(workspace), 'CLOSED');
    const deadlines = [
        { deadline: 'DUE_DATE' as const, name: null, date: dateOnly(row.dueDate) },
        { deadline: 'MILESTONE' as const, name: milestone?.name ?? null, date: dateOnly(milestone?.dueDate ?? null) },
        { deadline: 'PROJECT' as const, name: row.project.name, date: dateOnly(row.project.dueDate) },
    ];
    const why = await explain(ctx, row.projectId, of, deadlines, workspace, (timeline) => explainItem(timeline, row.id, whatIf));
    // Gone between the two reads: moved to another project, or deleted.
    if (why === null) throw notFound('Work item not found');
    return why;
}

/** Why a milestone is late or will be, by its items. `projectId`: the project it is asked for in; one of another project is a 404. */
export async function getWhyMilestoneLate(ctx: RequestContext, milestoneId: string, { projectId, whatIf = null }: { projectId?: string; whatIf?: WhatIfAsked | null } = {}): Promise<WhyLate> {
    await assertCanReadMilestones(ctx, milestoneId);
    await assertCanReadWorkItems(ctx);
    const { milestone, project, workspace } = await runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const found = await MilestoneRepository.getById(db, ctx, milestoneId);
        const its = found && (projectId === undefined || found.projectId === projectId) ? await ProjectRepository.getVisible(db, ctx, v, found.projectId) : null;
        if (!found || !its) throw notFound('Milestone not found');
        return { milestone: found, project: its, workspace: (await resolveWorkingCalendars(db, ctx, [])).workspace };
    });
    const of = { kind: 'MILESTONE' as const, milestoneId: milestone.id, name: milestone.name, projectKey: project.keyPrefix };
    const dueDate = dateOnly(milestone.dueDate);
    const why = await explain(ctx, milestone.projectId, of, [{ deadline: 'MILESTONE', name: milestone.name, date: dueDate }], workspace, (timeline) => explainMilestone(timeline, milestone.id, whatIf));
    // No item of the project is left to read it by, so nothing holds it up.
    return why ?? emptyWhy(of, todayOf(workspace), 'CLOSED');
}
