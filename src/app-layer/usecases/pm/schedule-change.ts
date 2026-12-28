/**
 * A change of a project's dates as one proposal (Islestone module 7.5b; its
 * roadmap 7.5): which work items must keep their dates, not start before a day
 * or be done by one, read when it is proposed, asked again when it is approved,
 * and written in one transaction as the approver. The queue, its guards and its
 * review are Platform's, as for every proposal (`usecases/pm/agent-proposals.ts`
 * says how the three steps divide).
 *
 *   - **The code gives the dates.** The agent names items and constraints; the
 *     module's one schedule engine computes every new date
 *     (`domain/pm/schedule/solve.ts`, `lib/pm/schedule-change/draft.ts`).
 *   - **One project, and only what its reader may see.** Items of the project
 *     move, each only where its proposer could have changed its dates by hand and
 *     sees everything that holds it up. Every other item stands where it is. A
 *     reader who may not see one it names is told "a work item you cannot see".
 *   - **Nobody is reassigned.** Who does the work is no part of it (ADR 0006).
 *   - **Approved as read, or not at all.** It is stored with the version of every
 *     item that moves and of every one a new date rests on. Where one has changed
 *     since, or the engine would now start a moved item later than was shown, it is
 *     refused before the approval is recorded, and has to be asked for again.
 *   - **Written by the sibling of a reschedule** (`work-item-reschedule.ts`): its
 *     locks, its versions, its audit entries. Items that already show the new dates
 *     say that it was done, so a second approval finds the first one's.
 */
import { fromEpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import { itemTree } from '@/app-layer/domain/pm/schedule/tree';
import { unseenProjects, visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanEditWorkItems, assertCanReadWorkItems, mayReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { WorkItemRelationRepository } from '@/app-layer/repositories/pm/WorkItemRelationRepository';
import { WorkItemRepository, type WorkItemGateRow } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import type { PrismaTx } from '@/lib/db-context';
import { AppError, badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { draftScheduleChange, staysBecause, type AskedConstraint, type ScheduleGround } from '@/lib/pm/schedule-change/draft';
import type { ScheduleChangeRequestItem } from '@/lib/pm/schedule-change/request';
import { SCHEDULE_CHANGE_LIMITS, type ScheduleChange, type ScheduleChangeShownTo, type StayReason } from '@/lib/pm/schedule-change/types';
import { hiddenFieldsSet } from '@/lib/pm/work-items/field-sets';
import { computeTimelineSchedule, scheduleInputOf, scheduleStatusOf, withRowDates, type TimelineData, type TimelineRow } from '@/lib/pm/work-items/timeline';

import { carryingOut } from './agent-proposals';
import { resolveApiWorkItemId } from './api-v1';
import { loadFieldSets } from './field-set';
import { inWorkItemGraphQueue } from './work-item-graph-queue';
import { assertDatesWritable, lockForDates, staleAmong, writeDatesOfLocked, type RescheduleDates } from './work-item-reschedule';
import { assertProjectWritable, dateOnly, keyOf, loadVisibleItem } from './work-item-shared';
import { getProjectTimeline } from './work-item-timeline';

/** 400: the change cannot be proposed as sent; `details.faults` lists each fault with the item as the agent named it. */
export const PM_SCHEDULE_CHANGE_INVALID = 'PM_SCHEDULE_CHANGE_INVALID' as const;
/** 409: an item changed since the change was proposed, or its new dates no longer hold. */
export const PM_SCHEDULE_CHANGE_OUTDATED = 'PM_SCHEDULE_CHANGE_OUTDATED' as const;

/** Faults one refusal names; more would only hide the first ones. */
const FAULTS_TOLD = 30;
/** Items one sentence names. */
const NAMES_TOLD = 5;

interface Fault {
    /** As the agent named it; null for the request as a whole. */
    ref: string | null;
    says: string;
}

const asked = (ref: string): string => JSON.stringify(ref.slice(0, 40));

function changeRefused(faults: readonly Fault[]): AppError {
    const shared = new Map<string, string[]>();
    for (const { ref, says } of faults) shared.set(says, [...(shared.get(says) ?? []), ...(ref === null ? [] : [ref.slice(0, 40)])]);
    const lines = [...shared].map(([says, refs]) => (refs.length > 0 ? `${[...new Set(refs)].join(', ')}: ${says}` : `${says[0]!.toUpperCase()}${says.slice(1)}`));
    const more = lines.length > FAULTS_TOLD ? [`And ${lines.length - FAULTS_TOLD} more.`] : [];
    return badRequest(`This schedule change cannot be proposed. ${[...lines.slice(0, FAULTS_TOLD), ...more].join(' ')}`, { reason: PM_SCHEDULE_CHANGE_INVALID, faults: faults.slice(0, FAULTS_TOLD) });
}

// ─── Proposing ────────────────────────────────────────────────────────────

type Asked = ScheduleChangeRequestItem['constraints'][number];

/** An item an agent named, as it may see it; null, and a fault, where it may not. */
async function itemNamed(ctx: RequestContext, ref: string, faults: Fault[]): Promise<WorkItemGateRow | null> {
    try {
        const id = await resolveApiWorkItemId(ctx, ref);
        return await runInPmReadContext(ctx, async (db) => loadVisibleItem(db, ctx, await visibleProjects(ctx, db), id));
    } catch (err) {
        if (!(err instanceof AppError) || err.status !== 404) throw err;
        faults.push({ ref: null, says: `${asked(ref)} is not a work item you can see.` });
        return null;
    }
}

/** The project of the first item that is one, with its timeline, and each named item's row in it. */
async function itemsNamed(ctx: RequestContext, constraints: readonly Asked[], faults: Fault[]): Promise<{ projectId: string; timeline: TimelineData; named: Array<{ asked: Asked; row: TimelineRow }> } | null> {
    const found = new Map<string, WorkItemGateRow | null>();
    const read = async (ref: string) => {
        if (!found.has(ref)) found.set(ref, await itemNamed(ctx, ref, faults));
        return found.get(ref)!;
    };
    let first: WorkItemGateRow | null = null;
    for (const c of constraints) {
        // guardrail-allow: n+1 — until the first item that is found, at most SCHEDULE_CHANGE_LIMITS.items (100).
        first = await read(c.workItem);
        if (first) break;
    }
    if (!first) return null;
    assertProjectWritable(first.project);
    const answer = await getProjectTimeline(ctx, first.projectId);
    if ('tooLarge' in answer) {
        const { count, what, limit } = answer.tooLarge;
        throw changeRefused([{ ref: null, says: `the project has ${count} ${what}, and dates are computed for at most ${limit}.` }]);
    }
    const { timeline } = answer;
    const { projectId } = first;
    const rows = new Map(timeline.rows.filter((r) => !r.context).flatMap((r) => [[r.id, r] as const, [r.key, r] as const]));
    const named: Array<{ asked: Asked; row: TimelineRow }> = [];
    for (const c of constraints) {
        // guardrail-allow: n+1 — only for a name the timeline does not hold: an old key, an item of another project, a mistake.
        const row = rows.get(c.workItem) ?? rows.get((await read(c.workItem))?.id ?? '');
        if (row) named.push({ asked: c, row });
        else if (found.get(c.workItem)) faults.push({ ref: c.workItem, says: `it is not in the project ${timeline.projects.find((p) => p.id === projectId)?.name}. One schedule change is about one project: propose another for the rest.` });
    }
    return { projectId, timeline, named };
}

const STAYS_SAYS: Record<Exclude<StayReason, 'PARENT' | 'OTHER_PROJECT'>, string> = {
    STARTED: 'it has started, so its dates stay as they are. Leave it out.',
    NO_DATES: 'it has no dates to move. It needs a start or a due date first.',
    REVERSED: 'its start date is after its due date. That has to be corrected first.',
    HIDDEN_DATES: 'its type does not show a date it has, so its dates stay as they are. Leave it out.',
    UNSEEN_BLOCKER: 'it waits for a work item you cannot see, so its dates stay as they are. Leave it out.',
};

/** What is wrong with one item's constraints, read by themselves. */
function faultsOf({ fixed, notBefore, finishBy }: Asked, asOf: string): string[] {
    if (!fixed && !notBefore && !finishBy) return ['name fixed, notBefore or finishBy for it.'];
    if (fixed && (notBefore || finishBy)) return ['fixed keeps both its dates. Leave notBefore and finishBy out, or leave fixed out.'];
    const latest = `${Number(asOf.slice(0, 4)) + SCHEDULE_CHANGE_LIMITS.yearsAhead}${asOf.slice(4)}`;
    const faults = Object.entries({ notBefore, finishBy }).flatMap(([field, date]) => {
        if (!date) return [];
        if (date < asOf) return [`${field} has passed: today is ${asOf}.`];
        return date > latest ? [`${field} is more than ${SCHEDULE_CHANGE_LIMITS.yearsAhead} years ahead.`] : [];
    });
    return notBefore && finishBy && notBefore > finishBy ? [...faults, 'notBefore is after finishBy.'] : faults;
}

/** What the timeline does not say: whose type hides a date it carries, and who waits for an item the proposer may not see. */
async function groundOf(ctx: RequestContext, projectId: string, timeline: TimelineData): Promise<ScheduleGround> {
    const own = timeline.rows.filter((r) => !r.context && scheduleStatusOf(r.stateCategory) === 'open');
    const dated = own.filter((r) => r.startDate !== null || r.dueDate !== null);
    return runInPmReadContext(ctx, async (db) => {
        const sets = await loadFieldSets(db, ctx, dated.map((r) => r.typeId), projectId, null);
        const hiddenDates = new Set(dated.filter(({ typeId, startDate, dueDate }) => hiddenFieldsSet(sets.get(typeId)!.set, { startDate, dueDate }).length > 0).map((r) => r.id));
        const v = await visibleProjects(ctx, db);
        if (v.kind === 'ALL' || timeline.hiddenDependencies === 0) return { projectId, hiddenDates, unseenBlockers: new Set() };
        const tree = itemTree(scheduleInputOf(timeline).items);
        const families = new Map(own.map((r) => [r.id, [r.id, ...tree.ancestorsOf(r.id)]]));
        const blocked = await WorkItemRelationRepository.openBlockersOf(db, ctx, v, [...new Set([...families.values()].flat())], 1);
        const byUnseen = new Set(blocked.filter((b) => b.hidden > 0).map((b) => b.blockedId));
        return { projectId, hiddenDates, unseenBlockers: new Set([...families].filter(([, family]) => family.some((id) => byUnseen.has(id))).map(([id]) => id)) };
    });
}

/** Why a constraint cannot be met, for the agent, which may ask for something else. */
function unmetSays(constraints: ReadonlyArray<AskedConstraint & { key: string }>, u: ScheduleChange['unmet'][number]): string {
    const c = constraints[u.constraint]!;
    const other = u.hold.kind === 'CONSTRAINT' ? constraints[u.hold.constraint]! : null;
    const about = { FIXED: 'keeps its dates', NOT_BEFORE: 'may not start earlier', FINISH_BY: 'must be done by its own day' };
    const why =
        u.hold.kind === 'CONSTRAINT'
            ? `${other!.key} ${about[other!.kind]}`
            : { TODAY: `there are too few working days from today on, beginning with ${u.hold.workItem.key}`, STARTED: `${u.hold.workItem.key} has started and ends when it ends`, STAYS: `the dates of ${u.hold.workItem.key} cannot be moved here` }[u.hold.kind];
    if (c.kind === 'FINISH_BY') return `${u.workItem.key} cannot be done by ${c.date}: ${u.day} is the earliest, because ${why}.`;
    if (c.kind === 'FIXED') return `${u.workItem.key} cannot keep its dates: it can start on ${u.day} at the earliest, because ${why}.`;
    return `${u.workItem.key} starts on ${u.day}, before ${c.date}, because ${why}.`;
}

/** The change with every item read and every new date computed, or everything that is wrong with it. */
export async function readScheduleChange(ctx: RequestContext, { constraints: sent }: ScheduleChangeRequestItem): Promise<ScheduleChange> {
    await assertCanReadWorkItems(ctx);
    if (sent.length > SCHEDULE_CHANGE_LIMITS.items) throw changeRefused([{ ref: null, says: `it names ${sent.length} work items, and one change takes at most ${SCHEDULE_CHANGE_LIMITS.items}.` }]);
    const faults: Fault[] = [];
    const read = await itemsNamed(ctx, sent, faults);
    if (!read) throw changeRefused(faults);
    const { projectId, timeline, named } = read;
    const ground = await groundOf(ctx, projectId, timeline);
    const tree = itemTree(scheduleInputOf(timeline).items);
    const rows = new Map(timeline.rows.map((r) => [r.id, r]));

    const constraints: Array<AskedConstraint & { key: string }> = [];
    const seen = new Set<string>();
    for (const { asked: c, row } of named) {
        const say = (says: string) => faults.push({ ref: row.key, says });
        if (seen.has(row.id)) say('it is named more than once. Give all that is asked of it together.');
        seen.add(row.id);
        faultsOf(c, timeline.asOf).forEach(say);
        const status = scheduleStatusOf(row.stateCategory);
        if (status === null || status === 'done') {
            say('it is closed; its dates are history.');
            continue;
        }
        const own = tree.children.has(row.id) ? null : staysBecause(row, ground);
        if (own !== null) say(STAYS_SAYS[own as keyof typeof STAYS_SAYS]);
        else if (tree.children.has(row.id) && tree.leavesOf(row.id).every((id) => scheduleStatusOf(rows.get(id)!.stateCategory) !== 'open' || staysBecause(rows.get(id)!, ground) !== null)) {
            say('it has its dates from its sub-items, and none of those can be moved.');
        }
        const of = { id: row.id, key: row.key };
        if (c.fixed) constraints.push({ ...of, kind: 'FIXED', date: null });
        if (c.notBefore) constraints.push({ ...of, kind: 'NOT_BEFORE', date: c.notBefore });
        if (c.finishBy) constraints.push({ ...of, kind: 'FINISH_BY', date: c.finishBy });
    }
    if (faults.length > 0) throw changeRefused(faults);

    const drafted = draftScheduleChange(timeline, constraints, ground);
    if (drafted.ok) return drafted.change;
    const whole = (says: string) => changeRefused([{ ref: null, says }]);
    switch (drafted.error) {
        case 'CYCLE':
            throw whole('work items of this project block each other in a loop, so no date can be computed. A person has to take one of those relations out first.');
        case 'TOO_LARGE':
            throw whole('the project has too many work items for its dates to be computed.');
        case 'TOO_MANY_MOVES':
            throw whole(`it would move ${drafted.count} work items, and one change moves at most ${SCHEDULE_CHANGE_LIMITS.moves}. Ask for less at once.`);
        case 'NOTHING_MOVES':
            if (drafted.unmet.length === 0) throw whole('the dates hold all of this already, so there is nothing to change.');
            throw changeRefused(drafted.unmet.map((u) => ({ ref: null, says: unmetSays(constraints, u) })));
    }
}

/**
 * These changes as one reader is shown them (8.4c). While no project is closed to
 * them a change is what was stored, and nothing is read. Otherwise a line about an
 * item they may not see now is null, dates and all.
 */
export async function scheduleChangesShown(db: PrismaTx, ctx: RequestContext, changes: readonly ScheduleChange[]): Promise<readonly ScheduleChangeShownTo[]> {
    const visible = await visibleProjects(ctx, db);
    if ((await unseenProjects(ctx, db, visible)).size === 0) return changes;
    const ids = [...new Set(changes.flatMap(itemsIn))];
    const seen = new Set(mayReadWorkItems(ctx) ? (await WorkItemRepository.findVisibleByIds(db, ctx, visible, ids)).map((w) => w.id) : []);
    const waiting = [...new Set(changes.flatMap((c) => c.stays.items.flatMap((s) => (s.why === 'UNSEEN_BLOCKER' && seen.has(s.workItem.id) ? s.workItem.id : []))))];
    const unseen = new Set((await WorkItemRelationRepository.openBlockersOf(db, ctx, visible, waiting, 1)).filter((b) => b.hidden > 0).map((b) => b.blockedId));
    const ref = <W extends { id: string }>(w: W): W | null => (seen.has(w.id) ? w : null);
    const line = <L extends { workItem: { id: string } }>(l: L): L | null => (seen.has(l.workItem.id) ? l : null);
    return changes.map((c) => ({
        ...c,
        constraints: c.constraints.map(line),
        moves: c.moves.map((m) => line(m) && { ...m, because: m.because.kind === 'AFTER' ? { ...m.because, workItem: ref(m.because.workItem) } : m.because }),
        unmet: c.unmet.map((u) => (line(c.constraints[u.constraint]!) && line(u) ? { ...u, hold: u.hold.kind === 'CONSTRAINT' ? u.hold : { ...u.hold, workItem: ref(u.hold.workItem) } } : null)),
        stays: { ...c.stays, items: c.stays.items.map((s) => line(s) && { ...s, why: s.why === 'UNSEEN_BLOCKER' && unseen.has(s.workItem.id) ? 'UNSEEN_BY_READER' : s.why }) },
        restsOn: c.restsOn.filter((r) => seen.has(r.id)),
    }));
}

/** Every item a change names. */
function itemsIn(c: ScheduleChange): string[] {
    return [
        ...c.constraints.map((x) => x.workItem.id),
        ...c.moves.flatMap((m) => [m.workItem.id, ...(m.because.kind === 'AFTER' ? [m.because.workItem.id] : [])]),
        ...c.unmet.flatMap((u) => [u.workItem.id, ...(u.hold.kind === 'CONSTRAINT' ? [] : [u.hold.workItem.id])]),
        ...c.stays.items.map((s) => s.workItem.id),
        ...c.restsOn.map((r) => r.id),
    ];
}

// ─── Approving ────────────────────────────────────────────────────────────

const datesIn = (change: ScheduleChange): RescheduleDates[] => change.moves.map((m) => ({ id: m.workItem.id, version: m.version, ...m.to }));

/** Every item shows its new dates: an approval that broke off after its write is done, not old. */
const isDone = (change: ScheduleChange, byId: ReadonlyMap<string, WorkItemGateRow>): boolean =>
    change.moves.every(({ workItem, to }) => {
        const item = byId.get(workItem.id);
        return item !== undefined && dateOnly(item.startDate) === to.startDate && dateOnly(item.dueDate) === to.dueDate;
    });

const outdated = (changed: 'workItem' | 'version' | 'date' | 'schedule') => ({ reason: PM_SCHEDULE_CHANGE_OUTDATED, changed });
const outOfSight = (): ConflictError => new ConflictError('A work item of this change is no longer in the project, or you cannot see it. Reject the proposal and ask again.', outdated('workItem'));

/** Refuse, as the approver, a change with an item in it that is not what it was worked out from. */
async function assertUnchanged(db: PrismaTx, ctx: RequestContext, change: ScheduleChange, byId: ReadonlyMap<string, WorkItemGateRow>): Promise<void> {
    const changes = datesIn(change);
    const gone = change.moves.filter((m) => byId.get(m.workItem.id)?.projectId !== change.project.id);
    if (gone.length > 0) throw outOfSight();
    const versions = await WorkItemRepository.versionsOf(db, ctx, change.restsOn.map((r) => r.id));
    const moved = change.restsOn.filter((r) => versions.get(r.id) !== r.version);
    const stale = [...staleAmong(changes, byId), ...moved];
    if (stale.length > 0) {
        const keys = stale.flatMap(({ id }) => byId.get(id) ?? []).map(keyOf);
        // Only those the approver may see are named.
        if (keys.length === 0) throw new ConflictError('A work item you cannot see changed since this was proposed. Reject the proposal and ask again.', outdated('version'));
        const names = keys.length > NAMES_TOLD ? `${keys.slice(0, NAMES_TOLD).join(', ')} (+${keys.length - NAMES_TOLD})` : keys.join(', ');
        throw new ConflictError(`${names} changed since this was proposed. Reject the proposal and ask again.`, outdated('version'));
    }
    await assertDatesWritable(db, ctx, changes, byId);
}

/** The engine over the plan as the approver sees it now, with the new dates in it: refuse where it places an item later than they were shown. */
async function assertStillHolds(ctx: RequestContext, change: ScheduleChange): Promise<void> {
    const read = await getProjectTimeline(ctx, change.project.id);
    const after = 'tooLarge' in read ? null : withRowDates(read.timeline, change.moves.map((m) => ({ id: m.workItem.id, ...m.to })));
    const schedule = after && computeTimelineSchedule(after);
    if (!after || !schedule?.ok) throw new ConflictError('The dates of this project can no longer be computed. Reject the proposal.', outdated('schedule'));
    const placed = new Map(schedule.items.map((i) => [i.id, i]));
    for (const { workItem, to } of change.moves) {
        const at = placed.get(workItem.id);
        if (!at) throw outOfSight();
        // The engine lays an item with a due date alone as early as it can: only its end is held to.
        if (to.startDate !== null ? fromEpochDay(at.earliestStart) <= to.startDate : fromEpochDay(at.earliestFinish) <= to.dueDate!) continue;
        const { key } = after.rows.find((r) => r.id === workItem.id)!;
        const date = (to.startDate ?? to.dueDate)!;
        if (date < after.asOf) throw new ConflictError(`${key} was to move to ${date}, which has passed. Reject the proposal and ask again.`, outdated('date'));
        throw new ConflictError(`${key} can no longer move to ${date}: something it waits for ends later now. Reject the proposal and ask again.`, outdated('schedule'));
    }
}

/**
 * Refuse a change that no longer stands as it was shown. Each sentence is said to
 * the person about to approve it, who can only reject it and ask for another.
 */
export async function assertScheduleChangeStillStands(ctx: RequestContext, change: ScheduleChange): Promise<void> {
    await assertCanEditWorkItems(ctx);
    const done = await runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const project = await ProjectRepository.getVisible(db, ctx, v, change.project.id);
        if (!project) throw notFound('Project not found');
        const ids = [...change.moves.map((m) => m.workItem.id), ...change.restsOn.map((r) => r.id)];
        const byId = new Map((await WorkItemRepository.findVisibleByIds(db, ctx, v, ids)).map((i) => [i.id, i]));
        if (isDone(change, byId)) return true;
        assertProjectWritable(project);
        await assertUnchanged(db, ctx, change, byId);
        return false;
    });
    if (!done) await assertStillHolds(ctx, change);
}

/** Write the new dates as the approver, all or none. Answers the project's id. */
export async function applyScheduleChange(ctx: RequestContext, change: ScheduleChange, proposalId: string): Promise<string> {
    await assertCanEditWorkItems(ctx);
    const as = carryingOut(ctx, proposalId);
    const changes = datesIn(change);
    const projectId = change.project.id;
    // The workspace's graph turn before the transaction, then the locks, as a reschedule takes them.
    return inWorkItemGraphQueue(as.tenantId, () =>
        runInPmContext(as, async (db) => {
            const held = await lockForDates(db, as, [...changes, ...change.restsOn].map((c) => c.id));
            if (isDone(change, held.byId)) return projectId;
            await assertUnchanged(db, as, change, held.byId);
            const { project } = held.byId.get(changes[0]!.id)!;
            await writeDatesOfLocked(db, as, held, changes, (item) => ({ details: `Changed the dates of ${keyOf(item)} with an approved schedule change`, metadata: {} }));
            await logEvent(db, as, {
                action: 'PROJECT_SCHEDULE_CHANGED',
                entityType: 'Project',
                entityId: projectId,
                details: `Changed the dates of ${changes.length} work items in ${project.keyPrefix}, as approved`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'Project', operation: 'updated', summary: 'PROJECT_SCHEDULE_CHANGED' },
                metadata: { items: changes.length, workItemIds: changes.map((c) => c.id) },
            });
            return projectId;
        }),
    );
}
