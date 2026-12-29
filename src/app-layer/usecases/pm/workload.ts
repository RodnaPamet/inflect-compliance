/**
 * The Workload page's read (Islestone module A21b; Islestone's
 * `usecases/workload.ts`, sub-phases 3.5b and 3.5c, same licensor; its ADR 0013
 * and owner decisions 284 to 299). Both reads ask `pm_workload.view`, write
 * nothing, and never read a time-off type.
 *
 * `GET /pm/workload`: `from` a Monday not before the current week (400
 * `WORKLOAD_RANGE`), at most 26 weeks. The people are the active ones and the
 * deactivated who still hold open work, at most 500 active, read one past and
 * refused 422 `WORKLOAD_TOO_LARGE`, never cut. Filters narrow the PEOPLE
 * (decision 297): named people (`me` the caller), the people a recipient list
 * of the workspace resolves to, those with counted work of a project or team in
 * the window, those over capacity in some week. A person's cells always count
 * all their visible work; a project or team filter reports its share beside it.
 *
 * Per person and week: the capacity, the hours of their counted work placed
 * there and how far over capacity they are; beside them "No dates", "Not
 * estimated", "Points work" and "Later". Work assigned to nobody is one row of
 * its own. Counted work (decision 292) is live, open, in a visible, unarchived
 * project, of a team estimating in hours, with a counted estimate; what is left
 * of it is its estimate less the time recorded on it when the caller holds
 * `pm_time.view` (decision 295), else the estimate.
 *
 * **Work of a private project the caller is not in** (8.4b) still fills a person's
 * weeks, or they would look free: its hours are counted ({@link readCounted}) and the
 * cell shows them as one figure with no name. No count of items, no share, no unassigned
 * work and no way to rebalance says anything else of it. That is for a signed-in person
 * alone; an API key is told of its own projects, as before.
 *
 * `GET /pm/workload/cell`: the items that fill one person's week, most minutes
 * first, at most 200, each with its minutes and why; listed only when the
 * caller may read work items. For a week over capacity, the ways to rebalance
 * it (decision 299), worked out only for a signed-in person who may assign work
 * items or change their dates: nothing is stored or moved, and an option only
 * opens an existing confirmation.
 */
import { fromEpochDay, isoWeekday, toEpochDay, todayIn, type EpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import { UNSEEN_PROJECT } from '@/app-layer/domain/pm/unseen-projects';
import { formatKey } from '@/app-layer/domain/pm/work-item-key';
import { capacityByWeek, type CapacityPerson, type CapacityRowSpec, type TimeOffDaySpec } from '@/app-layer/domain/pm/workload/capacity';
import { REBALANCE_LIMITS, planRebalance, type RebalanceOptions } from '@/app-layer/domain/pm/workload/options';
import { buildWorkload, hasShareInWindow, isOverInWindow, type ItemCalendar, type WorkloadItemSpec, type WorkloadRowFigures } from '@/app-layer/domain/pm/workload/workload';
import { resolveListRecipients } from '@/app-layer/notifications/pm/recipient-list';
import { seesProject, visibleProjects, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { mayViewTime } from '@/app-layer/policies/pm/time';
import { mayAssignWorkItems, mayEditWorkItems, mayReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { assertCanViewWorkload } from '@/app-layer/policies/pm/workload';
import { PmMemberRepository, type WorkloadPersonRecord } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { TimeEntryRepository } from '@/app-layer/repositories/pm/TimeEntryRepository';
import { WorkItemRepository, type WorkItemWorkloadRow } from '@/app-layer/repositories/pm/WorkItemRepository';
import { WorkloadRepository } from '@/app-layer/repositories/pm/WorkloadRepository';
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { WorkloadCellQuery, WorkloadQuery } from '@/app-layer/schemas/pm/workload.schemas';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { AppError, badRequest, notFound } from '@/lib/errors/types';
import { todayClock } from '@/lib/pm/clock';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { dateOnlyValue } from '@/lib/pm/time/week';
import { WORKLOAD_LIMITS } from '@/lib/pm/workload/time-off';
import type { WorkloadCellData, WorkloadCellItem, WorkloadData, WorkloadPersonRow, WorkloadRebalance } from '@/lib/pm/workload/types';

import { DEFAULT_WEEKLY_MINUTES, assertPeopleBound, todayOfCalendars, workspaceToday } from './workload-shared';
import { resolveWorkingCalendars, type WorkingCalendarSet } from './working-calendar';

/** The most capacity rows and time-off dates one read takes (500 people, 26 weeks). */
const CAPACITY_ROWS_TAKE = 20_000;
const TIME_OFF_ROWS_TAKE = 100_000;
/** The most assignees the unplaced counts return. */
const UNPLACED_GROUPS_TAKE = 50_000;

/** The `userId` of the cell for work assigned to nobody. */
export const UNASSIGNED_CELL = 'unassigned';

function assertItemBound(count: number): void {
    if (count <= WORKLOAD_LIMITS.itemLimit) return;
    throw new AppError(`This places more than ${WORKLOAD_LIMITS.itemLimit} work items; narrow it.`, 'WORKLOAD_TOO_LARGE', 422, true, { reason: 'WORKLOAD_TOO_LARGE', limit: WORKLOAD_LIMITS.itemLimit });
}

const itemTake = WORKLOAD_LIMITS.itemLimit + 1;

/** The window: its first Monday (not before the current week) and its weeks. */
function windowOf(calendars: WorkingCalendarSet, from: string | undefined, weekCount: number) {
    const { today, currentWeek, timeZone } = todayOfCalendars(calendars);
    const first = from ? toEpochDay(from) : currentWeek;
    if (isoWeekday(first) !== 1 || first < currentWeek) {
        throw badRequest('Workload is read from a Monday, the current week or later.', { reason: 'WORKLOAD_RANGE' });
    }
    return { today, currentWeek, timeZone, first, last: first + 7 * weekCount - 1 };
}

/** Only the current week shows overdue work (on today): a later window reads what is due in it or after. */
const dueFrom = (first: EpochDay, currentWeek: EpochDay): Date | null => (first > currentWeek ? dateOnlyValue(fromEpochDay(first)) : null);

/** Each calendar's today in its own zone, computed once per calendar. */
function itemCalendars(calendars: WorkingCalendarSet): (teamId: string) => ItemCalendar {
    const todayByCalendar = new Map(calendars.all().map((c) => [c.id, todayIn(c.timeZone, todayClock(c.timeZone))]));
    return (teamId) => {
        const c = calendars.forTeam(teamId);
        return { calendar: c.compiled, today: todayByCalendar.get(c.id)! };
    };
}

function pushTo<T>(map: Map<string, T[]>, key: string, value: T): void {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
}

/** The capacity inputs of several people, read in ONE statement (the default, their rows, their time-off dates). */
async function capacityOf(db: PrismaTx, ctx: RequestContext, people: readonly WorkloadPersonRecord[], first: EpochDay, last: EpochDay) {
    const read = await WorkloadRepository.capacityInputs(db, ctx, {
        userIds: people.map((p) => p.userId),
        from: fromEpochDay(first),
        to: fromEpochDay(last),
        rowsTake: CAPACITY_ROWS_TAKE,
        timeOffTake: TIME_OFF_ROWS_TAKE,
    });
    const rowsBy = new Map<string, CapacityRowSpec[]>();
    for (const r of read.rows) pushTo(rowsBy, r.userId, { effectiveFrom: toEpochDay(r.effectiveFrom), weeklyMinutes: r.weeklyMinutes, calendarTeamId: r.calendarTeamId });
    const offBy = new Map<string, TimeOffDaySpec[]>();
    for (const r of read.timeOff) pushTo(offBy, r.userId, { day: toEpochDay(r.day), minutes: r.minutes });
    return {
        defaultWeeklyMinutes: read.defaultWeeklyMinutes ?? DEFAULT_WEEKLY_MINUTES,
        person: (p: WorkloadPersonRecord): CapacityPerson => ({ active: p.active, rows: rowsBy.get(p.userId) ?? [], timeOff: offBy.get(p.userId) ?? [] }),
    };
}

/**
 * The counted work: what the caller sees, and, for a person, what else fills people's
 * weeks. Work they do not see that is nobody's, or stands in no week, fills none, and is
 * left out.
 */
async function readCounted(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, query: Parameters<typeof WorkItemRepository.listForWorkload>[3]): Promise<WorkItemWorkloadRow[]> {
    if (v.kind === 'ALL' || !isPersonContext(ctx)) return WorkItemRepository.listForWorkload(db, ctx, v, query);
    const rows = await WorkItemRepository.listForWorkload(db, ctx, { kind: 'ALL' }, query);
    // A read that reached its bound is refused by its length, never told as if it were whole.
    if (rows.length === query.take) return rows;
    return rows.filter((r) => seesProject(v, r.projectId) || (r.assigneeId !== null && (r.startDate !== null || r.dueDate !== null)));
}

/** The counted items as plain data, those of an unseen project without its name, each with its time spent when the caller may see it (decision 295). */
async function countedItems(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, rows: readonly WorkItemWorkloadRow[]): Promise<{ items: WorkloadItemSpec[]; timeSpentCounted: boolean }> {
    const timeSpentCounted = mayViewTime(ctx);
    const spent = timeSpentCounted ? await TimeEntryRepository.totalsForItems(db, ctx, rows.map((r) => r.id)) : null;
    return {
        timeSpentCounted,
        items: rows.map((r) => ({
            id: r.id,
            assigneeId: r.assigneeId,
            projectId: seesProject(v, r.projectId) ? r.projectId : UNSEEN_PROJECT,
            teamId: r.teamId,
            startDate: r.startDate ? toEpochDay(r.startDate) : null,
            dueDate: r.dueDate ? toEpochDay(r.dueDate) : null,
            estimateMinutes: r.estimateMinutes ?? 0,
            spentMinutes: spent ? (spent.get(r.id) ?? 0) : null,
        })),
    };
}

// ─── The page ───────────────────────────────────────────────────────

type UnplacedCounts = Awaited<ReturnType<typeof WorkItemRepository.workloadUnplacedCounts>>[number];

function personRow(p: WorkloadPersonRecord, figures: WorkloadRowFigures, unplaced: UnplacedCounts | undefined): WorkloadPersonRow {
    return {
        userId: p.userId,
        name: p.name,
        active: p.active,
        ...(p.withoutSeat && { withoutSeat: true as const }),
        capacity: figures.capacity.map((w) => w.capacityMinutes),
        weeklyMinutes: figures.capacity.map((w) => w.weeklyMinutes),
        timeOffMinutes: figures.capacity.map((w) => w.timeOffMinutes),
        timeOffDays: figures.capacity.map((w) => w.timeOffDays.map(fromEpochDay)),
        allocated: figures.allocated,
        over: figures.over,
        share: figures.share,
        later: figures.later,
        noDates: figures.noDates,
        notEstimated: unplaced?.notEstimated ?? 0,
        pointsWork: unplaced?.pointsWork ?? { count: 0, points: 0 },
    };
}

/** The people a filter names (each once, `me` the caller; a list resolved now), or null for everybody. */
async function namedPeople(db: PrismaTx, ctx: RequestContext, named: string[] | null, listId: string | undefined): Promise<string[] | null> {
    if (!listId) return named;
    const { userIds } = await resolveListRecipients(db, ctx, { listIds: [listId], projectId: null, may: () => true });
    return named ? named.filter((id) => userIds.includes(id)) : userIds;
}

export async function getWorkload(ctx: RequestContext, query: WorkloadQuery): Promise<WorkloadData> {
    await assertCanViewWorkload(ctx);
    const weekCount = query.weeks ?? WORKLOAD_LIMITS.weeksDefault;
    if (weekCount < 1 || weekCount > WORKLOAD_LIMITS.weeksMax) throw badRequest(`A workload read covers 1 to ${WORKLOAD_LIMITS.weeksMax} weeks.`, { reason: 'WORKLOAD_RANGE' });
    const userIds = query.userId ? [...new Set(query.userId.split(',').map((id) => (id === 'me' ? ctx.userId : id)))] : null;
    const over = query.over === 'true';

    return runInPmReadContext(ctx, async (db) => {
        // Every calendar of the workspace in one read (bounded): today's zones and the people's and items' calendars.
        const calendars = await resolveWorkingCalendars(db, ctx);
        const win = windowOf(calendars, query.from, weekCount);
        const v = await visibleProjects(ctx, db);
        const only = await namedPeople(db, ctx, userIds, query.recipientListId);

        // The unplaced counts first: every assignee with open work is a row of them, so the one read of people can
        // also take the members who are deactivated or have no seat, and still hold some.
        const counts = await WorkItemRepository.workloadUnplacedCounts(db, ctx, v, { assigneeIds: only ?? undefined, take: UNPLACED_GROUPS_TAKE });
        const people = await PmMemberRepository.workloadPeople(db, ctx, { active: only ?? 'all', holders: counts.map((c) => c.assigneeId) }, WORKLOAD_LIMITS.personLimit + 1 + counts.length);
        assertPeopleBound(people.filter((p) => p.active).length);

        const capacity = await capacityOf(db, ctx, people, win.first, win.last);
        const rows = await readCounted(db, ctx, v, {
            assigneeIds: only ? people.map((p) => p.userId) : undefined,
            dueOnOrAfter: dueFrom(win.first, win.currentWeek),
            take: itemTake,
        });
        assertItemBound(rows.length);
        const { items, timeSpentCounted } = await countedItems(db, ctx, v, rows);

        const share = query.projectId || query.teamId ? { projectId: query.projectId, teamId: query.teamId } : undefined;
        const { rows: figures, unassigned } = buildWorkload({
            firstMonday: win.first,
            weekCount,
            people: people.map((p) => ({ userId: p.userId, person: capacity.person(p) })),
            capacity: { defaultWeeklyMinutes: capacity.defaultWeeklyMinutes, calendarFor: (teamId) => calendars.forTeam(teamId).compiled },
            items,
            calendarOfTeam: itemCalendars(calendars),
            share,
        });
        const unplaced = new Map(counts.map((c) => [c.assigneeId, c]));
        const shown = (row: WorkloadRowFigures) => (!share || hasShareInWindow(row)) && (!over || isOverInWindow(row));
        const showUnassigned = only === null && !over && (unassigned.placedCount > 0 || unassigned.noDates.count > 0) && shown(unassigned);

        return {
            weeks: Array.from({ length: weekCount }, (_, i) => fromEpochDay(win.first + 7 * i)),
            today: fromEpochDay(win.today),
            timeZone: win.timeZone,
            people: people.flatMap((p) => {
                const row = figures.get(p.userId)!;
                return shown(row) ? [personRow(p, row, unplaced.get(p.userId))] : [];
            }),
            unassigned: showUnassigned ? { allocated: unassigned.allocated, share: unassigned.share, later: unassigned.later, noDates: unassigned.noDates } : null,
            calendars: calendars.all().map((c) => ({ id: c.id, timeZone: c.timeZone })),
            timeSpentCounted,
            filters: { userIds, projectId: query.projectId ?? null, teamId: query.teamId ?? null, recipientListId: query.recipientListId ?? null, over },
        };
    });
}

// ─── One cell ───────────────────────────────────────────────────────

/** A stored date-only value as `YYYY-MM-DD`, or NULL. */
const dayString = (d: Date | null): string | null => (d ? fromEpochDay(toEpochDay(d)) : null);
const dayOf = (d: EpochDay | null): string | null => (d === null ? null : fromEpochDay(d));

/** The items to show, each with its key and its project, while the caller sees that project. */
async function keyedItems(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, rows: readonly WorkItemWorkloadRow[], ids: ReadonlySet<string>) {
    const shown = rows.filter((r) => ids.has(r.id));
    const projects = new Map((await ProjectRepository.visibleByIds(db, ctx, v, [...new Set(shown.map((r) => r.projectId))])).map((p) => [p.id, p]));
    return new Map(
        shown.flatMap((row) => {
            const project = projects.get(row.projectId);
            return project ? [[row.id, { row, project, key: formatKey(project.keyPrefix, row.number) }] as const] : [];
        }),
    );
}

/** The ways to rebalance as the browser reads them. */
function rebalanceData(plan: RebalanceOptions, keyed: Awaited<ReturnType<typeof keyedItems>>, offered: WorkloadRebalance['offered'], assignUnavailable: boolean): WorkloadRebalance {
    return {
        items: plan.items.flatMap(({ itemId, minutes, assignTo, moveTo }) => {
            const k = keyed.get(itemId);
            if (!k) return [];
            return [
                {
                    id: itemId,
                    key: k.key,
                    title: k.row.title,
                    projectId: k.project.id,
                    minutes,
                    startDate: dayString(k.row.startDate),
                    dueDate: dayString(k.row.dueDate),
                    assignTo,
                    moveTo: moveTo && { startDate: dayOf(moveTo.startDate), dueDate: dayOf(moveTo.dueDate), from: fromEpochDay(moveTo.from), to: fromEpochDay(moveTo.to) },
                },
            ];
        }),
        dueDuringTimeOff: plan.dueDuringTimeOff.flatMap((d) => {
            const k = keyed.get(d.itemId);
            return k ? [{ id: d.itemId, key: k.key, title: k.row.title, dueDate: fromEpochDay(d.dueDate) }] : [];
        }),
        offered,
        assignUnavailable,
        searchWeeks: REBALANCE_LIMITS.searchWeeks,
    };
}

/**
 * The items that fill one person's week (or the unassigned's), with the week's
 * figures and, for a week over capacity, the ways to rebalance it.
 *
 * A caller who could be offered a way has the counted work read over the
 * options' window: every member's when they may assign (the people on each item's
 * project and their weeks), else the person's.
 */
export async function getWorkloadCell(ctx: RequestContext, query: WorkloadCellQuery): Promise<WorkloadCellData> {
    await assertCanViewWorkload(ctx);
    const forUnassigned = query.userId === UNASSIGNED_CELL;
    const userId = query.userId === 'me' ? ctx.userId : query.userId;
    const itemsShown = mayReadWorkItems(ctx);
    // Only a signed-in person is offered a way to rebalance; an agent never computes one (Islestone's ADR 0003).
    const acts = itemsShown && isPersonContext(ctx);
    const offered = { assign: acts && mayAssignWorkItems(ctx), moveDates: acts && mayEditWorkItems(ctx) };
    const mayRebalance = !forUnassigned && (offered.assign || offered.moveDates);

    return runInPmReadContext(ctx, async (db) => {
        const calendars = await resolveWorkingCalendars(db, ctx);
        const win = windowOf(calendars, query.week, 1);
        const v = await visibleProjects(ctx, db);
        const weeksAhead = (win.first - win.currentWeek) / 7;
        const tooFar = mayRebalance && weeksAhead > REBALANCE_LIMITS.cellWeeksAhead;
        // The options' window: from the current week to some weeks after the cell's.
        const options = mayRebalance && !tooFar ? { first: win.currentWeek, weekCount: weeksAhead + 1 + REBALANCE_LIMITS.weeksAfterCell } : null;

        const personItems = () =>
            readCounted(db, ctx, v, {
                ...(forUnassigned ? { unassignedOnly: true } : { assigneeIds: [userId] }),
                dueOnOrAfter: options ? null : dueFrom(win.first, win.currentWeek),
                take: itemTake,
            });
        // Every member's counted work, to name whom an item could go to; above the read's bound, the person's alone and nobody.
        const everyone = options && offered.assign ? await readCounted(db, ctx, v, { take: itemTake }) : null;
        const everyoneRead = everyone !== null && everyone.length <= WORKLOAD_LIMITS.itemLimit;
        const rows = everyoneRead ? everyone : await personItems();
        assertItemBound(rows.length);
        const { items: allItems, timeSpentCounted } = await countedItems(db, ctx, v, rows);
        const items = allItems.filter((i) => i.assigneeId === (forUnassigned ? null : userId));

        // The person, whatever their status, and the other active people holding work on the same projects.
        const projects = new Set(items.map((i) => i.projectId).filter((id) => id !== UNSEEN_PROJECT));
        const peers = everyoneRead ? [...new Set(allItems.flatMap((i) => (i.assigneeId !== null && i.assigneeId !== userId && projects.has(i.projectId) ? [i.assigneeId] : [])))] : [];
        const people = forUnassigned ? [] : await PmMemberRepository.workloadPeople(db, ctx, { active: peers, anyStatus: [userId] }, peers.length + 1);
        const record = people.find((p) => p.userId === userId) ?? null;
        if (!forUnassigned && !record) throw notFound('Member not found');

        const capacity = await capacityOf(db, ctx, people, options ? options.first : win.first, options ? options.first + 7 * options.weekCount - 1 : win.last);
        const capacityCtx = { defaultWeeklyMinutes: capacity.defaultWeeklyMinutes, calendarFor: (teamId: string | null) => calendars.forTeam(teamId).compiled };
        const calendarOfTeam = itemCalendars(calendars);
        const figures = buildWorkload({
            firstMonday: win.first,
            weekCount: 1,
            people: record ? [{ userId, person: capacity.person(record) }] : [],
            capacity: capacityCtx,
            items,
            calendarOfTeam,
        });
        const row = record ? figures.rows.get(userId)! : figures.unassigned;
        const filling = (figures.placed.get(record ? userId : null) ?? [])
            .filter((p) => p.placement.weeks[0]! > 0)
            .sort((a, b) => b.placement.weeks[0]! - a.placement.weeks[0]! || (a.item.id < b.item.id ? -1 : 1));
        const seen = filling.filter((p) => p.item.projectId !== UNSEEN_PROJECT);
        const listed = itemsShown ? seen.slice(0, WORKLOAD_LIMITS.cellItems) : [];
        const isOver = row.over[0]! > 0;

        // The ways to rebalance a week over capacity: worked out in code, never stored.
        let plan: RebalanceOptions | null = null;
        if (options && isOver && record) {
            const weeks = Array.from({ length: options.weekCount }, (_, i) => options.first + 7 * i);
            const asRebalanced = (p: WorkloadPersonRecord) => ({
                userId: p.userId,
                name: p.name,
                capacity: capacityByWeek(capacity.person(p), weeks, capacityCtx).map((w) => w.capacityMinutes),
                items: allItems.filter((i) => i.assigneeId === p.userId),
            });
            plan = planRebalance({
                firstMonday: options.first,
                weekCount: options.weekCount,
                cellWeek: win.first,
                person: asRebalanced(record),
                wholeDaysOff: capacity.person(record).timeOff.filter((t) => t.minutes === null).map((t) => t.day),
                others: everyoneRead ? people.filter((p) => p.userId !== userId).map(asRebalanced) : null,
                calendarOfTeam,
                offer: offered,
            });
        }

        const shownIds = new Set([...listed.map((p) => p.item.id), ...(plan ? [...plan.items, ...plan.dueDuringTimeOff].map((i) => i.itemId) : [])]);
        const keyed = await keyedItems(db, ctx, v, rows, shownIds);
        const week = row.capacity[0];
        return {
            userId: record ? userId : UNASSIGNED_CELL,
            name: record?.name ?? null,
            active: record?.active ?? true,
            ...(record?.withoutSeat && { withoutSeat: true as const }),
            week: fromEpochDay(win.first),
            capacityMinutes: week?.capacityMinutes ?? null,
            weeklyMinutes: week?.weeklyMinutes ?? null,
            allocatedMinutes: row.allocated[0]!,
            overMinutes: row.over[0]!,
            timeOff: record
                ? capacity
                      .person(record)
                      .timeOff.filter((t) => t.day >= win.first && t.day <= win.last)
                      .map((t) => ({ day: fromEpochDay(t.day), minutes: t.minutes }))
                : [],
            items: listed.flatMap(({ item, remainingMinutes, placement }): WorkloadCellItem[] => {
                const k = keyed.get(item.id);
                if (!k) return [];
                return [
                    {
                        id: item.id,
                        key: k.key,
                        title: k.row.title,
                        projectId: k.project.id,
                        projectName: k.project.name,
                        startDate: dayString(k.row.startDate),
                        dueDate: dayString(k.row.dueDate),
                        estimateMinutes: item.estimateMinutes,
                        remainingMinutes,
                        minutes: placement.weeks[0]!,
                        reason: placement.reason,
                        workingDays: placement.workingDays,
                        from: fromEpochDay(placement.from),
                        to: fromEpochDay(placement.to),
                    },
                ];
            }),
            moreItems: itemsShown ? seen.length - listed.length : 0,
            otherProjectsMinutes: filling.reduce((sum, p) => sum + (p.item.projectId === UNSEEN_PROJECT ? p.placement.weeks[0]! : 0), 0),
            itemsShown,
            timeSpentCounted,
            rebalance: plan && rebalanceData(plan, keyed, offered, offered.assign && !everyoneRead),
            rebalanceNote: tooFar && isOver ? 'TOO_FAR_AHEAD' : null,
        };
    });
}

/** Today in the workspace calendar's zone: the Workload pages' month and first week. */
export async function getWorkloadToday(ctx: RequestContext): Promise<string> {
    await assertCanViewWorkload(ctx);
    return runInPmReadContext(ctx, async (db) => fromEpochDay((await workspaceToday(db, ctx)).today));
}
