/**
 * A whole plan of one project as one proposal (Islestone module 7.1a; its
 * roadmap 7.1): milestones, work items in up to three levels, how long each
 * takes and what waits for what, read when it is proposed, asked again when it
 * is approved, and made in one transaction as the approver. The queue, its
 * guards and its review are Platform's, as for every proposal
 * (`usecases/pm/agent-proposals.ts` says how the three steps divide).
 *
 *   - **The code gives the dates.** The agent sends an order and lengths, and at
 *     most one wished start or finish. `domain/pm/plan.ts` lays the items out on
 *     the team's working days with the module's one schedule engine.
 *   - **Every fault at once.** A plan is long, and sending it again costs its
 *     whole length, so a refusal names each item at fault by the agent's own key
 *     with what to do about it.
 *   - **Approved as read.** What is stored holds ids, positions and dates.
 *     Approving computes nothing again: where the project no longer takes the
 *     plan as it was shown, or its first days have passed, it is refused before
 *     the approval is recorded, and the plan has to be asked for again.
 *   - **All of it or nothing**, through the module's own creates, inside the
 *     queues and under the graph lock that they take. `PmPlanResult` makes a
 *     second approval find the first one's.
 */
import type { EstimateUnit } from '@prisma/client';

import { labelsByName, namedIn } from '@/app-layer/domain/pm/by-name';
import { drawPlan, layOutPlan, missedSinceProposed, type PlanFault } from '@/app-layer/domain/pm/plan';
import { fromEpochDay, toEpochDay, todayIn } from '@/app-layer/domain/pm/schedule/calendar';
import { isClosedCategory } from '@/app-layer/domain/pm/workflow-state';
import { assertCanManageMilestones } from '@/app-layer/policies/pm/milestone';
import { unseenProjects, visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanCreateWorkItem, assertCanEditWorkItems, assertCanReadWorkItems, mayReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { LabelRepository } from '@/app-layer/repositories/pm/LabelRepository';
import { MilestoneRepository } from '@/app-layer/repositories/pm/MilestoneRepository';
import { PmPlanResultRepository } from '@/app-layer/repositories/pm/PmPlanResultRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { TeamRepository } from '@/app-layer/repositories/pm/TeamRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import { WorkItemTypeRepository } from '@/app-layer/repositories/pm/WorkItemTypeRepository';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import type { PrismaTx } from '@/lib/db-context';
import { AppError, badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { todayClock } from '@/lib/pm/clock';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { planEstimateColumns, planNumbers } from '@/lib/pm/plan/outline';
import type { PlanRequestItem } from '@/lib/pm/plan/request';
import { PLAN_LIMITS, type PlanItem, type PlanProposal, type PlanShownTo } from '@/lib/pm/plan/types';
import { parseEstimate } from '@/lib/pm/work-items/estimate';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { carryingOut } from './agent-proposals';
import { resolveApiWorkItemId } from './api-v1';
import { checkCreate, FIELD_HIDDEN, isFieldSetRefusal, loadFieldSets, type LoadedFieldSet } from './field-set';
import { createMilestoneInTx } from './milestone';
import { inProjectSequenceQueue } from './project-sequence-queue';
import { createWorkItemInTx, startingState } from './work-item';
import { lockWorkItemGraph } from './work-item-graph-lock';
import { inWorkItemGraphQueue } from './work-item-graph-queue';
import { relateWorkItemsInTx } from './work-item-relations';
import { assertProjectWritable, dateOnly, keyOf, loadVisibleItem } from './work-item-shared';
import { resolveWorkingCalendars, type ResolvedCalendar } from './working-calendar';

/** 400: the plan cannot be proposed as sent; `details.faults` lists each fault with the agent's key. */
export const PM_PLAN_INVALID = 'PM_PLAN_INVALID' as const;
/** 409: the project changed since the plan was proposed, so it cannot be made as it was read. */
export const PM_PLAN_OUTDATED = 'PM_PLAN_OUTDATED' as const;
/** 409: an item of the plan would be made with its due date already past. */
export const PM_PLAN_DATES_PASSED = 'PM_PLAN_DATES_PASSED' as const;

/**
 * THE OWNER'S QUESTION "when does a plan start that names no start?" (phase 7),
 * here and nowhere else: this many days after the day it is proposed, or the
 * first working day after that. Somebody has still to read it.
 */
const STARTS_AFTER_DAYS = 1;

/** The bound a project template's create has too: sixty items and a hundred links, each made as a person makes one. */
const APPROVAL_TX = { timeout: 60_000 };

/** Faults one refusal names; more would only hide the first ones. */
const FAULTS_TOLD = 30;
/** Names one fault suggests. */
const NAMES_TOLD = 20;

/** Fields a plan can fill. Whatever else a type requires, no plan can. */
const FILLABLE: ReadonlySet<string> = new Set(['description', 'labels', 'estimate', 'milestone']);
const DATES: ReadonlySet<string> = new Set(['startDate', 'dueDate']);

const oneLine = (text: string) => sanitizePlainText(text).replace(/\s+/g, ' ').trim();
const plain = (text: string | null | undefined) => (text ? sanitizePlainText(text).trim() : '') || null;

/** The refusal: a fault several items share is said once, with all their keys. */
function planRefused(faults: readonly PlanFault[]): AppError {
    const shared = new Map<string, string[]>();
    for (const { key, says } of faults) shared.set(says, [...(shared.get(says) ?? []), ...(key === null ? [] : [key])]);
    const lines = [...shared].map(([says, keys]) => (keys.length > 0 ? `${[...new Set(keys)].join(', ')}: ${says}` : `${says[0]!.toUpperCase()}${says.slice(1)}`));
    const more = lines.length > FAULTS_TOLD ? [`And ${lines.length - FAULTS_TOLD} more.`] : [];
    return badRequest(`This plan cannot be proposed yet. ${[...lines.slice(0, FAULTS_TOLD), ...more].join(' ')}`, { reason: PM_PLAN_INVALID, faults: faults.slice(0, FAULTS_TOLD) });
}

/** Every text of the request as the queue will store it. Its keys are the agent's own and are never stored. */
function cleaned(plan: PlanRequestItem): PlanRequestItem {
    const notes = (list: readonly string[] | undefined) => (list ?? []).map(oneLine);
    return {
        ...plan,
        title: oneLine(plan.title),
        milestones: (plan.milestones ?? []).map((m) => ({ ...m, name: oneLine(m.name) })),
        items: plan.items.map((i) => ({ ...i, title: oneLine(i.title), description: plain(i.description), type: oneLine(i.type), labels: (i.labels ?? []).map(oneLine) })),
        assumptions: notes(plan.assumptions),
        openQuestions: notes(plan.openQuestions),
    };
}

// ─── What the project takes now ───────────────────────────────────────────

interface Ground {
    project: { id: string; name: string; teamId: string; keyPrefix: string; dueDate: Date | null };
    /** Whether a new item starts open: a type's required fields are asked of open items. */
    startsOpen: boolean;
    estimateUnit: EstimateUnit | null;
    types: Awaited<ReturnType<typeof WorkItemTypeRepository.list>>;
    labels: Awaited<ReturnType<typeof LabelRepository.list>>;
    milestones: Awaited<ReturnType<typeof MilestoneRepository.listForProject>>;
    calendar: ResolvedCalendar;
    today: number;
}

/** The project a plan is for, live, with everything the plan's names and dates are read against. */
async function groundOf(db: PrismaTx, ctx: RequestContext, projectId: string): Promise<Ground> {
    const project = await ProjectRepository.getVisible(db, ctx, await visibleProjects(ctx, db), projectId);
    if (!project) throw notFound('Project not found');
    assertProjectWritable(project);
    const state = await startingState(db, ctx, project.teamId);
    const calendar = (await resolveWorkingCalendars(db, ctx, [project.teamId])).forTeam(project.teamId);
    return {
        project,
        startsOpen: !isClosedCategory(state.category),
        estimateUnit: (await TeamRepository.estimateUnitOf(db, ctx, project.teamId)) ?? null,
        types: await WorkItemTypeRepository.list(db, ctx),
        labels: await LabelRepository.list(db, ctx, { teamId: project.teamId }),
        milestones: await MilestoneRepository.listForProject(db, ctx, project.id),
        calendar,
        today: todayIn(calendar.timeZone, todayClock(calendar.timeZone)),
    };
}

interface FieldGap {
    /** The type hides fields the plan fills; otherwise it requires fields the plan leaves empty. */
    hidden: boolean;
    fields: string[];
    names: string[];
}

/** What a type's field set has against an item of a plan, by the create's own check. */
function fieldGap(fieldSet: LoadedFieldSet, ground: Ground, item: { description: string | null; labels: number; estimate: number | null; aims: boolean }): FieldGap | null {
    const day = fromEpochDay(ground.today);
    const values = {
        description: item.description,
        assigneeId: null,
        waitingOnUserId: null,
        priority: 'NONE' as const,
        // Whether a field is filled is all that is asked here.
        labelIds: Array.from({ length: item.labels }, (_, i) => String(i)),
        startDate: day,
        dueDate: day,
        cycleId: null,
        milestoneId: item.aims ? '-' : null,
        goalId: null,
        estimate: item.estimate,
        customFields: {},
    };
    try {
        checkCreate(fieldSet, values, { open: ground.startsOpen });
        return null;
    } catch (err) {
        if (!(err instanceof AppError) || !isFieldSetRefusal(err)) throw err;
        const { reason, fields, fieldNames } = err.details as { reason: string; fields: string[]; fieldNames: string[] };
        return { hidden: reason === FIELD_HIDDEN, fields, names: fieldNames };
    }
}

// ─── Proposing ────────────────────────────────────────────────────────────

/** The existing items the plan relied on, each as the agent may see it. */
async function reliedOnItems(ctx: RequestContext, refs: readonly string[], faults: PlanFault[]): Promise<PlanProposal['reliedOn']> {
    const found: PlanProposal['reliedOn'] = [];
    for (const ref of new Set(refs)) {
        try {
            // guardrail-allow: n+1 — at most PLAN_LIMITS.reliedOn (20) keys, each through the one way a key is read.
            const id = await resolveApiWorkItemId(ctx, ref);
            const item = await runInPmReadContext(ctx, async (db) => loadVisibleItem(db, ctx, await visibleProjects(ctx, db), id));
            if (!found.some((other) => other.id === item.id)) found.push({ id: item.id, key: keyOf(item), title: item.title });
        } catch (err) {
            if (!(err instanceof AppError) || err.status !== 404) throw err;
            faults.push({ key: null, says: `reliedOn names ${JSON.stringify(ref.slice(0, 40))}, which is not a work item you can see.` });
        }
    }
    return found;
}

function suggested(names: readonly string[]): string {
    const shown = names.slice(0, NAMES_TOLD).join(', ');
    return names.length > NAMES_TOLD ? `${shown} and ${names.length - NAMES_TOLD} more` : shown;
}

/** Each item's type, labels and estimate, by the agent's key. */
function namesOf(plan: PlanRequestItem, ground: Ground, faults: PlanFault[]) {
    const typeByName = new Map(ground.types.map((t) => [t.name, t]));
    const labelByName = labelsByName(ground.labels);
    const unit = ground.estimateUnit;
    const named = new Map<string, Pick<PlanItem, 'type' | 'labels' | 'estimate'>>();
    for (const item of plan.items) {
        // Its id is on the same lists as its name, and means the same.
        const type = ground.types.find((t) => t.id === item.type) ?? namedIn(typeByName, item.type);
        if (!type) faults.push({ key: item.key, says: `there is no type ${JSON.stringify(item.type.slice(0, 40))}. The types are ${suggested([...typeByName.keys()])}.` });
        const labels = new Map<string, string>();
        for (const name of new Set(item.labels ?? [])) {
            const label = ground.labels.find((l) => l.id === name) ?? namedIn(labelByName, name);
            if (label) labels.set(label.id, label.name);
            else faults.push({ key: item.key, says: `there is no label ${JSON.stringify(name.slice(0, 40))}. ${labelByName.size > 0 ? `The labels are ${suggested([...labelByName.keys()])}.` : 'The team has none.'}` });
        }
        let estimate: number | null = null;
        if (item.estimate !== null && item.estimate !== undefined) {
            if (unit === null) faults.push({ key: null, says: 'this team does not estimate its work. Leave estimate out of every item.' });
            else {
                estimate = parseEstimate(unit, String(item.estimate));
                if (estimate === null) {
                    faults.push({ key: item.key, says: unit === 'POINTS' ? 'its estimate is not a number of points: whole, from 0 to 100.' : 'its estimate is not a number of hours, such as 4.5 or 2h 30m, at most 1000.' });
                }
            }
        }
        if (type) named.set(item.key, { type: { id: type.id, name: type.name }, labels: [...labels].map(([id, name]) => ({ id, name })), estimate });
    }
    return named;
}

/** What each type asks that the plan does not give, or cannot. */
function fieldFaults(gap: FieldGap, type: string): string {
    const names = gap.names.join(', ');
    if (gap.hidden) {
        return gap.fields.some((f) => DATES.has(f))
            ? `the type ${type} has no dates, and a plan gives every item its own. Use another type.`
            : `the type ${type} does not have ${names}. Leave that out.`;
    }
    return gap.fields.every((f) => FILLABLE.has(f))
        ? `the type ${type} needs ${names}. Fill that in.`
        : `the type ${type} needs ${names}, which a plan cannot fill. Use another type, or ask a person to make it optional.`;
}

/** A plan with every name read, every key replaced and every date computed, or everything that is wrong with it. */
export async function readPlanProposal(ctx: RequestContext, sent: PlanRequestItem): Promise<PlanProposal> {
    await assertCanReadWorkItems(ctx);
    const plan = cleaned(sent);
    const drawn = drawPlan(plan);
    const faults: PlanFault[] = [...drawn.faults];
    // More than the limit is a fault already, and none of the rest is read.
    const reliedOn = await reliedOnItems(ctx, (plan.reliedOn ?? []).slice(0, PLAN_LIMITS.reliedOn), faults);
    return runInPmContext(ctx, async (db) => {
        const ground = await groundOf(db, ctx, plan.projectId);
        const named = namesOf(plan, ground, faults);

        const milestoneByName = new Map(ground.milestones.map((m) => [m.name, m]));
        const milestones = (plan.milestones ?? []).map((m) => ({ key: m.key, name: m.name, existing: namedIn(milestoneByName, m.name) }));
        milestones.forEach((m, at) => {
            if (milestones.some((other, before) => before < at && other.name.toLowerCase() === m.name.toLowerCase())) faults.push({ key: m.key, says: 'another milestone of the plan has this name.' });
        });

        const { today } = ground;
        const wishedStart = plan.startOn ?? null;
        const wishedFinish = plan.finishBy ?? null;
        if (wishedStart && wishedFinish) faults.push({ key: null, says: 'name startOn or finishBy, not both.' });
        if (wishedStart && toEpochDay(wishedStart) < today) faults.push({ key: null, says: `startOn has passed: today is ${fromEpochDay(today)}.` });
        if (wishedFinish && toEpochDay(wishedFinish) <= today) faults.push({ key: null, says: `finishBy leaves no day to work: today is ${fromEpochDay(today)}.` });

        const { items } = drawn;
        if (items) {
            const fieldSets = await loadFieldSets(db, ctx, [...named.values()].map((n) => n.type.id), ground.project.id, ground.estimateUnit);
            for (const item of items) {
                const names = named.get(item.key);
                const gap = names && fieldGap(fieldSets.get(names.type.id)!, ground, { description: item.asked.description ?? null, labels: names.labels.length, estimate: names.estimate, aims: item.milestone !== null });
                if (gap) faults.push({ key: item.key, says: fieldFaults(gap, names.type.name) });
            }
        }
        const layout =
            items &&
            layOutPlan(items, {
                from: wishedStart ? toEpochDay(wishedStart) : today + STARTS_AFTER_DAYS,
                calendar: ground.calendar.spec,
                projectDue: ground.project.dueDate ? toEpochDay(ground.project.dueDate) : null,
                milestoneDue: milestones.map((m) => (m.existing?.dueDate ? toEpochDay(m.existing.dueDate) : null)),
                wishedFinish: wishedFinish ? toEpochDay(wishedFinish) : null,
            });
        if (layout && !layout.ok) faults.push(...layout.faults);
        if (faults.length > 0 || !items || !layout?.ok) throw planRefused(faults);

        const lastDay = (m: number) => fromEpochDay(Math.max(...items.flatMap((item, at) => (item.milestone === m ? [layout.items[at]!.finish] : []))));
        return {
            title: plan.title,
            project: { id: ground.project.id, name: ground.project.name },
            startDate: fromEpochDay(layout.start),
            finishDate: fromEpochDay(layout.finish),
            wishedStart,
            wishedFinish,
            milestones: milestones.map(({ name, existing }, m) => (existing ? { name: existing.name, existingId: existing.id, dueDate: dateOnly(existing.dueDate) } : { name, existingId: null, dueDate: lastDay(m) })),
            items: items.map((item, at) => ({
                title: item.asked.title,
                description: item.asked.description ?? null,
                ...named.get(item.key)!,
                days: item.days,
                startDate: fromEpochDay(layout.items[at]!.start),
                dueDate: fromEpochDay(layout.items[at]!.finish),
                parent: item.parent,
                milestone: item.milestone,
                waitsFor: [...item.waitsFor],
            })),
            estimateUnit: [...named.values()].some((n) => n.estimate !== null) ? ground.estimateUnit : null,
            assumptions: plan.assumptions ?? [],
            openQuestions: plan.openQuestions ?? [],
            reliedOn,
            warnings: [...layout.warnings],
        };
    });
}

/**
 * These plans as one reader is shown them (8.4c): an existing item one relied on is
 * read again as they may see it, and is null where they may not, or where it is gone.
 * While no project is closed to them a plan is what was stored, and no item is read.
 */
export async function plansShown(db: PrismaTx, ctx: RequestContext, plans: readonly PlanProposal[]): Promise<readonly PlanShownTo[]> {
    const ids = [...new Set(plans.flatMap((p) => p.reliedOn.map((w) => w.id)))];
    if (ids.length === 0) return plans;
    const visible = await visibleProjects(ctx, db);
    if ((await unseenProjects(ctx, db, visible)).size === 0) return plans;
    const seen = new Set(mayReadWorkItems(ctx) ? (await WorkItemRepository.findVisibleByIds(db, ctx, visible, ids)).map((w) => w.id) : []);
    return plans.map((p) => ({ ...p, reliedOn: p.reliedOn.map((w) => (seen.has(w.id) ? w : null)) }));
}

// ─── Approving ────────────────────────────────────────────────────────────

/**
 * Refuse a plan the project no longer takes as it was shown, naming what
 * changed. Each sentence is said to the person about to approve it, who can only
 * reject it and ask for another.
 */
export async function assertPlanStillStands(ctx: RequestContext, plan: PlanProposal): Promise<void> {
    await assertMayMakePlan(ctx);
    await runInPmContext(ctx, async (db) => {
        const ground = await groundOf(db, ctx, plan.project.id);
        const numbers = planNumbers(plan.items);
        const late = plan.items.findIndex((item) => toEpochDay(item.dueDate) < ground.today);
        if (late >= 0) {
            throw new ConflictError(`${numbers[late]} ${plan.items[late]!.title} was to be done by ${plan.items[late]!.dueDate}, which has passed. Reject the plan and ask for a new one.`, { reason: PM_PLAN_DATES_PASSED });
        }
        if (plan.estimateUnit !== null && plan.estimateUnit !== ground.estimateUnit) {
            throw new ConflictError('The team no longer estimates as this plan does. Reject the plan and ask for a new one.', { reason: PM_PLAN_OUTDATED, changed: 'estimateUnit' });
        }
        for (const m of plan.milestones) {
            const held = ground.milestones.find((other) => (m.existingId ? other.id === m.existingId : other.name === m.name));
            if (m.existingId && !held) throw new ConflictError(`The project no longer has the milestone ${m.name}. Reject the plan and ask for a new one.`, { reason: PM_PLAN_OUTDATED, changed: 'milestone' });
            if (!m.existingId && held) throw new ConflictError(`The project now has a milestone ${m.name}, which this plan would make. Reject the plan and ask for a new one.`, { reason: PM_PLAN_OUTDATED, changed: 'milestone' });
        }
        const missed = missedSinceProposed(plan, {
            project: dateOnly(ground.project.dueDate),
            milestones: plan.milestones.map((m) => dateOnly(ground.milestones.find((held) => held.id === m.existingId)?.dueDate ?? null)),
        });
        if (missed) {
            const details = { reason: PM_PLAN_OUTDATED, changed: 'dueDate' };
            if (missed.milestone === null) throw new ConflictError(`The project is now due on ${missed.date}, before this plan ends. Reject the plan and ask for a new one.`, details);
            throw new ConflictError(`The milestone ${plan.milestones[missed.milestone]!.name} is now due on ${missed.date}, before its work in this plan ends. Reject the plan and ask for a new one.`, details);
        }
        const labels = new Set(ground.labels.map((l) => l.id));
        const lost = plan.items.flatMap((i) => i.labels).find((l) => !labels.has(l.id));
        if (lost) throw new ConflictError(`The team can no longer use the label ${lost.name}. Reject the plan and ask for a new one.`, { reason: PM_PLAN_OUTDATED, changed: 'label' });
        const types = new Set(ground.types.map((t) => t.id));
        const closed = plan.items.map((i) => i.type).find((t) => !types.has(t.id));
        if (closed) throw new ConflictError(`The type ${closed.name} takes no new work items. Reject the plan and ask for a new one.`, { reason: PM_PLAN_OUTDATED, changed: 'type' });
        const fieldSets = await loadFieldSets(db, ctx, plan.items.map((i) => i.type.id), ground.project.id, ground.estimateUnit);
        for (const item of plan.items) {
            const gap = fieldGap(fieldSets.get(item.type.id)!, ground, { description: item.description, labels: item.labels.length, estimate: item.estimate, aims: item.milestone !== null });
            if (!gap) continue;
            const names = gap.names.join(', ');
            const details = { reason: PM_PLAN_OUTDATED, changed: 'fields', fields: gap.fields, fieldNames: gap.names };
            if (gap.hidden) throw new ConflictError(`Work items of the type ${item.type.name} no longer have these fields, which the plan fills: ${names}. Reject the plan and ask for a new one.`, details);
            throw new ConflictError(`Work items of the type ${item.type.name} now need these fields, which the plan leaves empty: ${names}. Reject the plan and ask for a new one.`, details);
        }
    });
}

/** A plan makes milestones, items and links, so it takes the key of each, as three people's acts would. */
async function assertMayMakePlan(ctx: RequestContext): Promise<void> {
    await assertCanCreateWorkItem(ctx);
    await assertCanManageMilestones(ctx);
    await assertCanEditWorkItems(ctx);
}

/**
 * Make the plan as the approver, once, and answer with its project. The
 * workspace's graph turn is taken before the project's, and the graph lock
 * before anything is read, as for every write that links items.
 */
export async function makeProposedPlan(ctx: RequestContext, plan: PlanProposal, proposalId: string): Promise<string> {
    await assertMayMakePlan(ctx);
    const as = await carryingOut(ctx, { proposalId });
    const projectId = plan.project.id;
    const make = async (db: PrismaTx): Promise<string> => {
        await lockWorkItemGraph(db, as.tenantId);
        const made = await PmPlanResultRepository.projectOf(db, as, proposalId);
        if (made) return made;
        const v = await visibleProjects(as, db);
        const project = await ProjectRepository.getVisible(db, as, v, projectId);
        if (!project) throw notFound('Project not found');
        assertProjectWritable(project);

        const newMilestones: string[] = [];
        const milestoneIds: string[] = [];
        for (const m of plan.milestones) {
            // guardrail-allow: n+1 — at most PLAN_LIMITS.milestones (10), each placed after the one before it.
            const id = m.existingId ?? (await createMilestoneInTx(db, as, project, { name: m.name, dueDate: m.dueDate })).id;
            if (!m.existingId) newMilestones.push(id);
            milestoneIds.push(id);
        }
        const itemIds: string[] = [];
        for (const item of plan.items) {
            // guardrail-allow: n+1 — one create an item, at most PLAN_LIMITS.items (60), each claiming its number in order and naming a parent made before it.
            const { id } = await createWorkItemInTx(db, as, {
                projectId,
                typeId: item.type.id,
                title: item.title,
                description: item.description ?? undefined,
                parentId: item.parent === null ? null : itemIds[item.parent]!,
                labelIds: item.labels.map((l) => l.id),
                startDate: item.startDate,
                dueDate: item.dueDate,
                milestoneId: item.milestone === null ? null : milestoneIds[item.milestone]!,
                ...planEstimateColumns(plan, item),
            });
            itemIds.push(id);
        }
        const rows = new Map((await WorkItemRepository.findVisibleByIds(db, as, v, itemIds)).map((row) => [row.id, row]));
        let linkCount = 0;
        for (const [at, item] of plan.items.entries()) {
            for (const blocker of item.waitsFor) {
                // guardrail-allow: n+1 — one relation a link, at most PLAN_LIMITS.links (100), each checked against the ones before it.
                await relateWorkItemsInTx(db, as, 'BLOCKS', rows.get(itemIds[blocker]!)!, rows.get(itemIds[at]!)!);
                linkCount += 1;
            }
        }
        await PmPlanResultRepository.record(db, as, proposalId, { projectId, workItemIds: itemIds, milestoneIds: newMilestones, linkCount });
        await logEvent(db, as, {
            action: 'PROJECT_PLAN_APPLIED',
            entityType: 'Project',
            entityId: projectId,
            details: `Made an approved plan of ${itemIds.length} work items in ${project.keyPrefix}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Project', operation: 'updated', summary: 'PROJECT_PLAN_APPLIED' },
            metadata: { milestones: newMilestones.length, items: itemIds.length, links: linkCount, workItemIds: itemIds, milestoneIds: newMilestones },
        });
        return projectId;
    };
    return inWorkItemGraphQueue(as.tenantId, () => inProjectSequenceQueue(as.tenantId, projectId, () => runInPmContext(as, make, APPROVAL_TX)));
}
