/**
 * What an agent proposes in the PM module, read and checked, and made as the
 * person who approves it (Islestone module 6.2b; its ADR 0003 sections 4 and 8
 * and owner decision 77). The queue, its guards and its review are Platform's
 * (`usecases/agent-proposals.ts`); this is the module's half, reached through
 * `src/lib/modules/pm/agent-proposals.ts`:
 *
 *   - **Reading a proposal** (`read…Proposal`) names what it is about as the
 *     agent may see it and refuses what the write would refuse, through the
 *     write's own checks: a required field left empty, a hidden one named, an
 *     archived project, a status of another team, a person who is no member.
 *     Nothing is written. An agent's key holds reading keys alone, so only
 *     those are asked here; the key the write takes is asked of the person the
 *     agent acts for, by the tool, and of the approver, by the queue.
 *   - **Checking it again** (`assert…StillStands`) is what approving asks
 *     before the approval is recorded, as the approver: a proposal that no
 *     longer fits leaves its row waiting, for somebody to reject. A change
 *     keeps the values it was made against, and is refused as stale only where
 *     one of those has changed since; anything else about the item may have.
 *   - **Making it** (`make…`, `apply…`) runs the module's own write as the
 *     approver, once: what a proposal made is recorded beside it, and a change
 *     the item already shows is done.
 *
 * What the approver makes says where it came from (`pmVia`: `agent-proposal`
 * and the proposal's id, on every audit entry), and its text mentions nobody:
 * the words are an agent's, and a mention is a person's own act.
 *
 * One nobody decided (6.3e) goes the same way, as the person the agent works
 * for: `at.automatic` names the agent, which every entry and the comment then
 * name beside them (`pmVia`: `agent-automatic`). Whether it may still be made so
 * is asked again inside each write, so an item reassigned a moment before is
 * refused and the proposal waits.
 */
import { assertCanCommentOnWorkItems, assertCanCreateWorkItem, assertCanEditWorkItems, assertCanReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { cycleLabel } from '@/app-layer/domain/pm/cycle';
import { isClosedCategory } from '@/app-layer/domain/pm/workflow-state';
import { assertCanReadCycles } from '@/app-layer/policies/pm/cycle';
import { assertCanReadGoals, mayReadGoals } from '@/app-layer/policies/pm/goal';
import { seesProject, visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { CustomFieldRepository, type CustomFieldRow } from '@/app-layer/repositories/pm/CustomFieldRepository';
import { CycleRepository } from '@/app-layer/repositories/pm/CycleRepository';
import { DelegateRepository } from '@/app-layer/repositories/pm/DelegateRepository';
import { FirmRepository } from '@/app-layer/repositories/pm/FirmRepository';
import { GoalRepository } from '@/app-layer/repositories/pm/GoalRepository';
import { PmProposalResultRepository } from '@/app-layer/repositories/pm/PmProposalResultRepository';
import { LabelRepository } from '@/app-layer/repositories/pm/LabelRepository';
import { MilestoneRepository } from '@/app-layer/repositories/pm/MilestoneRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { TeamRepository } from '@/app-layer/repositories/pm/TeamRepository';
import { WorkItemRepository, type WorkItemPatch } from '@/app-layer/repositories/pm/WorkItemRepository';
import { WorkItemTypeRepository } from '@/app-layer/repositories/pm/WorkItemTypeRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import type { ProposalCarriedOut, ProposalOvertaken } from '@/lib/modules/agent-proposal-types';
import { DESCRIPTION_BEFORE_MAX } from '@/lib/modules/pm/agent-proposals';
import type {
    AssignmentProposal,
    AssignmentProposalItem,
    CommentProposal,
    CommentProposalItem,
    Named,
    NamedEstimate,
    NamedFieldValue,
    NamedWorkItem,
    WorkItemChangeProposal,
    WorkItemChangeProposalItem,
    WorkItemProposal,
    WorkItemProposalItem,
} from '@/lib/modules/pm/agent-proposals';
import { plainTextToItemText } from '@/lib/pm/convert-plain-text';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { firmKey, waitingOnColumns } from '@/lib/pm/firms/firm';
import { CUSTOM_FIELD_TYPE_SPECS, type CustomFieldValueData } from '@/lib/pm/work-items/custom-fields';
import { countedEstimate, estimateColumnOf } from '@/lib/pm/work-items/estimate';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { resolveApiWorkItemId } from './api-v1';
import { assertCustomFieldFits, newItemFieldValues, setCustomFieldInTx } from './custom-field';
import { assertCycleFits, assertCycleTakesItems, setCycleInTx } from './cycle';
import { assertStillAutomatic, notAutomatic } from './delegate-automatic';
import { assertFieldWrite, checkCreate, ESTIMATE_UNIT_IF_RULED, loadFieldSet } from './field-set';
import { lockLinkableGoal } from './goal-shared';
import { assertMilestoneFits, assertMilestoneOfProject, setMilestoneInTx } from './milestone';
import {
    assertActiveMember,
    assertEditFits,
    assertLabelsUsable,
    assertNewItemMayWaitOn,
    assertParentAllowed,
    assertStateMove,
    assertWaitingOnFits,
    assignWorkItem,
    createWorkItemInTx,
    editWorkItemInTx,
    inCreateTurn,
    setWaitingOnInTx,
    setWorkItemState,
    startingState,
} from './work-item';
import { unknownKeysIn } from './unknown-keys';
import { assertReviewAllowsDone } from './work-item-review-defaults';
import { addComment } from './work-item-collab';
import { assertEstimateFits, estimateWriteFor, setEstimateInTx, typedEstimate } from './work-item-estimate';
import { assertGoalFits, setGoalInTx } from './work-item-goal';
import { lockWorkItemGraph } from './work-item-graph-lock';
import { assertLabelsFit, setLabelsInTx } from './work-item-labels';
import { assertProjectWritable, assertStartNotAfterDue, customFieldsOf, dateOnly, keyOf, loadWritableItem, parseDateOnly } from './work-item-shared';

/** 409: a value the change was made against is no longer what the item holds. */
export const PM_PROPOSAL_STALE = 'PM_PROPOSAL_STALE' as const;
/** 409: the description holds formatting, which a proposal's plain text would drop without saying so. */
export const PM_DESCRIPTION_FORMATTED = 'PM_DESCRIPTION_FORMATTED' as const;

/** 400: the description is longer than a reviewer is shown whole beside the new one. */
export const PM_DESCRIPTION_TOO_LONG = 'PM_DESCRIPTION_TOO_LONG' as const;

/** 400: a custom field's value holds characters the queue would store otherwise, so a reviewer would not read what is written. */
export const PM_VALUE_NOT_KEPT = 'PM_VALUE_NOT_KEPT' as const;
/** 400: the comment names a key that no work item the caller sees has; `details.keys` lists them. It would be posted as the approver's own words. */
export const PM_COMMENT_UNKNOWN_KEY = 'PM_COMMENT_UNKNOWN_KEY' as const;

/**
 * The approver's context, or that of the person the agent works for where nobody
 * decided, marked with the proposal it carries out and the agent session that
 * names it, so that the item's audit entries lead to the session also once the
 * run's own rows are deleted (H7). What nobody decided is refused without one: its
 * entry could not be written afterwards, since the write itself may end the session.
 */
export async function carryingOut(ctx: RequestContext, { proposalId: agentProposalId, automatic }: ProposalCarriedOut): Promise<RequestContext> {
    // Not a read context: the entry may have been written a moment ago, and a replica may not have it yet.
    const delegateSessionId = await runInPmContext(ctx, (db) => DelegateRepository.sessionNaming(db, ctx, agentProposalId));
    if (!automatic) return { ...ctx, pmVia: { via: 'agent-proposal', agentProposalId, ...(delegateSessionId ? { delegateSessionId } : {}) } };
    if (!delegateSessionId) throw notAutomatic();
    return { ...ctx, pmVia: { via: 'agent-automatic', agentProposalId, agentId: automatic.agentId, delegateSessionId } };
}

/** A text as the queue stores it, so what an item holds now compares with what a proposal read. */
const asStored = (text: string | null | undefined): string | null => (text ? sanitizePlainText(text) : null) || null;

const stale = (key: string, fields: readonly string[]): ConflictError =>
    new ConflictError(`${key} changed since this was proposed. Reject the proposal and ask again.`, { reason: PM_PROPOSAL_STALE, fields: [...fields] });

/** A member of the workspace by the name a reviewer knows them by. */
async function memberNamed(db: PrismaTx, ctx: RequestContext, userId: string): Promise<Named> {
    const contact = (await PmMemberRepository.contactsOf(db, ctx, [userId])).get(userId);
    return { id: userId, name: contact?.name ?? contact?.email ?? userId };
}

// ─── What a new item and a change of one both name (6.2c) ─────────────────

/**
 * The keys asked beside the item's own, by whoever names a goal and by a guest who
 * names a cycle, as the writes of a person ask them. Before any transaction, since a
 * refusal is audited.
 */
async function assertMayName(ctx: RequestContext, named: { goalId?: string | null; cycleId?: string | null }): Promise<void> {
    if (named.goalId) await assertCanReadGoals(ctx, 'Goal', named.goalId);
    // The cycles are closed to a guest (8.4f), who is not told whose one is.
    if (named.cycleId && ctx.projectGuest) await assertCanReadCycles(ctx, named.cycleId);
}

// Each names what an id stands for. One that stands for nothing here is its own name: the write's check, asked next, refuses it.
const cycleNamed = async (db: PrismaTx, ctx: RequestContext, id: string): Promise<Named> => {
    const cycle = await CycleRepository.getById(db, ctx, id);
    return { id, name: cycle ? cycleLabel(cycle) : id };
};
const milestoneNamed = async (db: PrismaTx, ctx: RequestContext, id: string): Promise<Named> => ({ id, name: (await MilestoneRepository.getById(db, ctx, id))?.name ?? id });
const goalNamed = async (db: PrismaTx, ctx: RequestContext, id: string): Promise<Named> => ({ id, name: (await GoalRepository.getManyLite(db, ctx, [id]))[0]?.title ?? id });

/** Whom an item waits on, a person or a firm, as one value (`waitingOnKeyOf`). */
async function waitingOnNamed(db: PrismaTx, ctx: RequestContext, key: string | null): Promise<Named | null> {
    const { waitingOnUserId, waitingOnFirmId } = waitingOnColumns(key);
    if (waitingOnFirmId) return { id: firmKey(waitingOnFirmId), name: (await FirmRepository.namesOf(db, ctx, [waitingOnFirmId])).get(waitingOnFirmId) ?? waitingOnFirmId };
    return waitingOnUserId ? memberNamed(db, ctx, waitingOnUserId) : null;
}
const waitsOn = (key: string | null) => {
    const { waitingOnUserId, waitingOnFirmId } = waitingOnColumns(key);
    return { userId: waitingOnUserId, firmId: waitingOnFirmId };
};
/** The one value a request's two fields make; undefined where it names neither. */
const askedWait = (item: { waitingOnId?: string | null; waitingOnFirmId?: string }): string | null | undefined =>
    item.waitingOnFirmId === undefined ? item.waitingOnId : firmKey(item.waitingOnFirmId);

/** A custom field's value as a reviewer reads it: an option or a person by name, a ticked box as a tick. */
async function fieldValueNamed(db: PrismaTx, ctx: RequestContext, field: CustomFieldRow, value: CustomFieldValueData | null): Promise<NamedFieldValue | null> {
    if (value === null) return null;
    // The queue reads every text as if it were HTML, which turns the "&copy=" of a link into a sign.
    if (typeof value === 'string' && sanitizePlainText(value) !== value) {
        throw badRequest(`${field.name} holds characters that a proposal cannot keep. A person can set it.`, { reason: PM_VALUE_NOT_KEPT, fields: [`cf:${field.id}`] });
    }
    const ids: readonly unknown[] = Array.isArray(value) ? value : [value];
    if (CUSTOM_FIELD_TYPE_SPECS[field.type].hasOptions) return { value, shown: field.options.filter((o) => ids.includes(o.id)).map((o) => o.name).join(', ') };
    if (field.type === 'PERSON') return { value, shown: (await memberNamed(db, ctx, String(value))).name };
    return { value, shown: value === true ? '✓' : String(value) };
}

// ─── A new work item ──────────────────────────────────────────────────────

/** An estimate an agent names, or one a proposal holds, which keeps the unit it was read in. */
type AskedAgain = Omit<WorkItemProposalItem, 'estimate'> & { estimate?: WorkItemProposalItem['estimate'] | NamedEstimate };

/** A proposed work item with every id named, or the refusal its create would give. */
export async function readWorkItemProposal(ctx: RequestContext, item: AskedAgain): Promise<WorkItemProposal> {
    await assertCanReadWorkItems(ctx);
    await assertMayName(ctx, item);
    const parentId = item.parent ? await resolveApiWorkItemId(ctx, item.parent) : null;
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const project = await ProjectRepository.getVisible(db, ctx, v, item.projectId);
        if (!project) throw notFound('Project not found');
        assertProjectWritable(project);
        const title = sanitizePlainText(item.title).trim();
        if (!title) throw badRequest('A work item needs a title.');
        const type = await WorkItemTypeRepository.getById(db, ctx, item.typeId);
        if (!type) throw notFound('Work item type not found');
        if (type.archivedAt) throw badRequest(`The type ${type.name} is archived and takes no new work items.`);
        const state = await startingState(db, ctx, project.teamId, item.statusId ?? undefined);
        const labelIds = [...new Set(item.labelIds ?? [])];
        const wanted = {
            description: asStored(item.description),
            priority: item.priority ?? 'NONE',
            assigneeId: item.assigneeId ?? null,
            startDate: item.startDate ?? null,
            dueDate: item.dueDate ?? null,
            cycleId: item.cycleId ?? null,
            milestoneId: item.milestoneId ?? null,
            goalId: item.goalId ?? null,
            waitingOnUserId: askedWait(item) ?? null,
        };
        const unit = item.estimate == null ? ESTIMATE_UNIT_IF_RULED : ((await TeamRepository.estimateUnitOf(db, ctx, project.teamId)) ?? null);
        const estimate = item.estimate == null || unit === ESTIMATE_UNIT_IF_RULED ? null : readEstimate(unit, item.estimate);
        const values = await newItemFieldValues(db, ctx, project.id, item.customFields ?? {});
        // Decision 77: a proposal is checked against its type's field set when it is made.
        const fieldSet = await loadFieldSet(db, ctx, type.id, project.id, unit);
        const customFields = Object.fromEntries(values.map(({ field, holds }) => [field.id, holds]));
        checkCreate(fieldSet, { ...wanted, labelIds, estimate: estimate?.value ?? null, customFields }, { open: !isClosedCategory(state.category) });
        assertStartNotAfterDue(wanted.startDate, wanted.dueDate);
        if (labelIds.length > 0) await assertLabelsUsable(db, ctx, labelIds, project.teamId);
        if (parentId) await assertParentAllowed(db, ctx, v, parentId, { projectId: project.id, subtreeHeight: 0 });
        const cycle = wanted.cycleId ? await assertCycleTakesItems(db, ctx, wanted.cycleId, project.teamId) : null;
        const milestone = wanted.milestoneId ? await assertMilestoneOfProject(db, ctx, wanted.milestoneId, project.id) : null;
        const goal = wanted.goalId ? await lockLinkableGoal(db, ctx, wanted.goalId) : null;
        if (wanted.assigneeId) await assertActiveMember(db, ctx, project.id, wanted.assigneeId);
        await assertNewItemMayWaitOn(db, ctx, { projectId: project.id, stateCategory: state.category }, waitsOn(wanted.waitingOnUserId));
        const waitingOn = await waitingOnNamed(db, ctx, wanted.waitingOnUserId);
        const fields = [];
        for (const { field, holds } of values) {
            // guardrail-allow: n+1 — one name per person field named, bounded by the schema (20).
            fields.push({ field: { id: field.id, name: field.name }, to: (await fieldValueNamed(db, ctx, field, holds))! });
        }
        const labels = labelIds.length > 0 ? await LabelRepository.getMany(db, ctx, labelIds) : [];
        return {
            project: { id: project.id, name: project.name },
            type: { id: type.id, name: type.name },
            title,
            description: wanted.description,
            status: item.statusId ? { id: state.id, name: state.name } : null,
            priority: wanted.priority,
            assignee: wanted.assigneeId ? await memberNamed(db, ctx, wanted.assigneeId) : null,
            parent: parentId ? await itemNamed(db, ctx, parentId) : null,
            labels: labels.map((l) => ({ id: l.id, name: l.name })),
            startDate: wanted.startDate,
            dueDate: wanted.dueDate,
            cycle: cycle ? { id: cycle.id, name: cycleLabel(cycle) } : null,
            milestone: milestone ? { id: milestone.id, name: milestone.name } : null,
            ...(goal ? { goal: { id: goal.id, name: goal.title } } : {}),
            ...(estimate ? { estimate } : {}),
            ...(waitingOn ? { waitingOn } : {}),
            ...(fields.length > 0 ? { customFields: fields } : {}),
        };
    });
}

/** In the team's unit now; one that names another unit is refused, never read again as this one. */
function readEstimate(unit: NamedEstimate['unit'] | null, asked: number | string | NamedEstimate): NamedEstimate {
    if (typeof asked !== 'object') return typedEstimate(unit, asked);
    estimateWriteFor(unit, asked.value, asked.unit);
    return asked;
}

async function itemNamed(db: PrismaTx, ctx: RequestContext, id: string): Promise<NamedWorkItem> {
    const item = await loadWritableItem(db, ctx, await visibleProjects(ctx, db), id);
    return { id: item.id, key: keyOf(item), title: item.title };
}

/** The create's input, from what the proposal names. */
const createInputOf = (p: WorkItemProposal) => ({
    projectId: p.project.id,
    typeId: p.type.id,
    title: p.title,
    description: p.description ?? undefined,
    stateId: p.status?.id,
    priority: p.priority,
    assigneeId: p.assignee?.id ?? null,
    parentId: p.parent?.id ?? null,
    labelIds: p.labels.map((l) => l.id),
    startDate: p.startDate,
    dueDate: p.dueDate,
    cycleId: p.cycle?.id ?? null,
    milestoneId: p.milestone?.id ?? null,
    goalId: p.goal?.id ?? null,
    customFields: Object.fromEntries((p.customFields ?? []).map(({ field, to }) => [field.id, to.value])),
});

/** Refuse a proposed work item the approver could no longer make as it reads. */
export async function assertWorkItemProposalStillStands(ctx: RequestContext, p: WorkItemProposal): Promise<void> {
    const { stateId, parentId, ...item } = createInputOf(p);
    const { userId, firmId } = waitsOn(p.waitingOn?.id ?? null);
    await readWorkItemProposal(ctx, { ...item, statusId: stateId, parent: parentId, estimate: p.estimate, waitingOnId: userId, waitingOnFirmId: firmId ?? undefined });
}

/** Make the proposed work item as the approver, once. */
export async function makeProposedWorkItem(ctx: RequestContext, p: WorkItemProposal, at: ProposalCarriedOut): Promise<string> {
    await assertCanCreateWorkItem(ctx);
    await assertMayName(ctx, { goalId: p.goal?.id, cycleId: p.cycle?.id });
    const as = await carryingOut(ctx, at);
    const input = {
        ...createInputOf(p),
        ...waitingOnColumns(p.waitingOn?.id ?? null),
        ...(p.estimate ? { [estimateColumnOf(p.estimate.unit)]: p.estimate.value } : {}),
    };
    return inCreateTurn(as, input, async (db) => {
        const made = await PmProposalResultRepository.find(db, as, at.proposalId);
        if (made) return made.workItemId;
        if (at.automatic) {
            // The graph's turn before any row, as every create beneath an item takes it.
            if (p.parent) await lockWorkItemGraph(db, as.tenantId);
            await assertStillAutomatic(db, as, p.parent?.id ?? null, at.automatic, { hold: true });
        }
        // Nobody read its words before it was made, and the agent may have them from an item of somebody outside.
        const { id } = await createWorkItemInTx(db, as, input, { fromOutside: at.automatic !== undefined });
        await PmProposalResultRepository.record(db, as, at.proposalId, { workItemId: id, automaticAgentId: at.automatic?.agentId });
        return id;
    });
}

// ─── A change of a work item ──────────────────────────────────────────────

/** The fields a change holds as one value on each side; its custom fields are a list of such. */
type ChangeField = Exclude<keyof WorkItemChangeProposal, 'workItem' | 'project' | 'customFields'>;
type Change = Partial<Omit<WorkItemChangeProposal, 'workItem' | 'project'>>;
type Asked = { readonly fields: ReadonlySet<ChangeField>; readonly customFieldIds: readonly string[] };

const CHANGE_FIELDS = ['title', 'description', 'type', 'priority', 'startDate', 'dueDate', 'status', 'labels', 'cycle', 'milestone', 'goal', 'estimate', 'waitingOn'] as const satisfies readonly ChangeField[];

/** What a stored change names. */
const askedIn = (p: Change): Asked => ({
    fields: new Set(CHANGE_FIELDS.filter((f) => p[f] !== undefined)),
    customFieldIds: (p.customFields ?? []).map(({ field }) => field.id),
});

/** The item's values a change may name, as a proposal stores them. What takes a read of its own is read only where it is asked. */
async function changeableValues(db: PrismaTx, ctx: RequestContext, id: string, { fields, customFieldIds }: Asked) {
    const v = await visibleProjects(ctx, db);
    const gate = await loadWritableItem(db, ctx, v, id);
    const row = await WorkItemRepository.getById(db, ctx, v, id);
    if (!row) throw notFound('Work item not found');
    const unit = fields.has('estimate') ? ((await TeamRepository.estimateUnitOf(db, ctx, gate.teamId)) ?? null) : null;
    const estimate = countedEstimate(unit, gate);
    const waits = gate.waitingOnFirmId ? firmKey(gate.waitingOnFirmId) : gate.waitingOnUserId;
    return {
        v,
        gate,
        row,
        unit,
        now: {
            title: asStored(row.title) ?? row.title,
            description: asStored(row.description),
            type: { id: row.type.id, name: row.type.name },
            priority: row.priority,
            startDate: dateOnly(row.startDate),
            dueDate: dateOnly(row.dueDate),
            status: { id: row.state.id, name: row.state.name },
            labels: fields.has('labels') ? (await LabelRepository.listForItem(db, ctx, id)).map(({ label }) => ({ id: label.id, name: label.name })) : [],
            cycle: fields.has('cycle') && gate.cycleId ? await cycleNamed(db, ctx, gate.cycleId) : null,
            milestone: fields.has('milestone') && gate.milestoneId ? await milestoneNamed(db, ctx, gate.milestoneId) : null,
            goal: fields.has('goal') && gate.goalId ? await goalNamed(db, ctx, gate.goalId) : null,
            estimate: unit !== null && estimate !== null ? { unit, value: estimate } : null,
            waitingOn: fields.has('waitingOn') ? await waitingOnNamed(db, ctx, waits) : null,
        } satisfies Record<ChangeField, unknown>,
        customFields: customFieldsOf(await CustomFieldRepository.valuesOfFields(db, ctx, id, customFieldIds)),
    };
}

type Changeable = Awaited<ReturnType<typeof changeableValues>>;

/** What a value is compared by: an id and never its name, a set in any order. */
function comparable(x: unknown): unknown {
    if (x === undefined) return null;
    if (x === null || typeof x !== 'object') return x;
    if (Array.isArray(x)) return x.map(comparable).sort().join(' ');
    if ('id' in x) return x.id;
    if ('unit' in x && 'value' in x) return `${String(x.value)} ${String(x.unit)}`;
    return 'value' in x ? comparable(x.value) : x;
}
const same = (a: unknown, b: unknown): boolean => comparable(a) === comparable(b);

/** The columns a change writes, for the edit's own checks and for the edit. */
function patchOf(p: Change): WorkItemPatch {
    return {
        ...(p.title ? { title: p.title.to } : {}),
        ...(p.description ? { description: p.description.to } : {}),
        ...(p.type ? { typeId: p.type.to.id } : {}),
        ...(p.priority ? { priority: p.priority.to } : {}),
        ...(p.startDate ? { startDate: parseDateOnly(p.startDate.to) } : {}),
        ...(p.dueDate ? { dueDate: parseDateOnly(p.dueDate.to) } : {}),
    };
}

/** What the change's own writes refuse: the edit's checks, the status's, or those of each field set by itself. Its custom fields are {@link assertCustomFieldFits}'s. */
async function assertChangeFits(db: PrismaTx, ctx: RequestContext, item: Changeable, p: Change): Promise<void> {
    if (p.status) {
        const { from, to } = await assertStateMove(db, ctx, item.gate, p.status.to.id);
        await assertReviewAllowsDone(db, ctx, [{ item: item.gate, fromCategory: from.category, toCategory: to.category }]);
    }
    if (p.labels) await assertLabelsFit(db, ctx, item.gate, idsOf(item.now.labels), idsOf(p.labels.to));
    if (p.cycle) await assertCycleFits(db, ctx, item.gate, p.cycle.to?.id ?? null);
    if (p.milestone) await assertMilestoneFits(db, ctx, item.gate, p.milestone.to?.id ?? null);
    if (p.goal) await assertGoalFits(db, ctx, item.gate, p.goal.to?.id ?? null);
    if (p.estimate) await assertEstimateFits(db, ctx, item.gate, estimateInput(p.estimate.to));
    if (p.waitingOn) await assertWaitingOnFits(db, ctx, item.gate, waitsOn(p.waitingOn.to?.id ?? null));
    const patch = patchOf(p);
    if (Object.keys(patch).length === 0) return;
    if (patch.description !== undefined && !isPlain(item.row)) {
        throw new ConflictError('The description holds formatting that a proposal cannot keep. Propose a comment instead.', { reason: PM_DESCRIPTION_FORMATTED });
    }
    await assertEditFits(db, ctx, item.v, item.gate, patch);
}

const idsOf = (named: readonly Named[]): string[] => named.map((n) => n.id);
const estimateInput = (e: NamedEstimate | null) => ({ value: e?.value ?? null, unit: e?.unit });

/** Whether the description is what its plain text alone would make: no formatting, no picture, no mention. */
function isPlain(row: { description: string | null; descriptionJson: string | null }): boolean {
    if (!row.description || !row.descriptionJson) return true;
    return JSON.stringify(JSON.parse(row.descriptionJson)) === JSON.stringify(plainTextToItemText(row.description));
}

/** What an agent asks to change. */
function askedBy(item: WorkItemChangeProposalItem): Asked {
    const named: Record<ChangeField, unknown> = {
        title: item.title,
        description: item.description,
        type: item.typeId,
        priority: item.priority,
        startDate: item.startDate,
        dueDate: item.dueDate,
        status: item.statusId,
        labels: item.labelIds,
        cycle: item.cycleId,
        milestone: item.milestoneId,
        goal: item.goalId,
        estimate: item.estimate,
        waitingOn: askedWait(item),
    };
    return { fields: new Set(CHANGE_FIELDS.filter((f) => named[f] !== undefined)), customFieldIds: Object.keys(item.customFields ?? {}) };
}

/** A proposed change, each field from what the item holds to what is proposed; a field that would not change is left out. */
export async function readWorkItemChangeProposal(ctx: RequestContext, item: WorkItemChangeProposalItem): Promise<WorkItemChangeProposal> {
    await assertCanReadWorkItems(ctx);
    // Clearing one asks too: the proposal names the goal or the cycle the item has.
    await assertMayName(ctx, { goalId: item.goalId === null ? '-' : item.goalId, cycleId: item.cycleId === null ? '-' : item.cycleId });
    const id = await resolveApiWorkItemId(ctx, item.workItem);
    return runInPmContext(ctx, async (db) => {
        const current = await changeableValues(db, ctx, id, askedBy(item));
        const { now, gate, row } = current;
        const to: Partial<Record<ChangeField, unknown>> = {};
        if (item.title !== undefined) {
            to.title = sanitizePlainText(item.title).trim();
            if (!to.title) throw badRequest('A work item needs a title.');
        }
        if (item.description !== undefined) to.description = asStored(item.description);
        if (item.typeId !== undefined) {
            const type = await WorkItemTypeRepository.getById(db, ctx, item.typeId);
            if (!type) throw notFound('Work item type not found');
            if (type.archivedAt && type.id !== now.type.id) throw badRequest(`The type ${type.name} is archived.`);
            to.type = { id: type.id, name: type.name };
        }
        if (item.priority !== undefined) to.priority = item.priority;
        if (item.startDate !== undefined) to.startDate = item.startDate;
        if (item.dueDate !== undefined) to.dueDate = item.dueDate;
        if (item.statusId !== undefined) {
            const move = await assertStateMove(db, ctx, gate, item.statusId);
            to.status = { id: move.to.id, name: move.to.name };
        }
        if (item.labelIds !== undefined) {
            const names = new Map((await LabelRepository.getMany(db, ctx, item.labelIds)).map((l) => [l.id, l.name]));
            to.labels = [...new Set(item.labelIds)].map((labelId) => ({ id: labelId, name: names.get(labelId) ?? labelId }));
        }
        if (item.cycleId !== undefined) to.cycle = item.cycleId && (await cycleNamed(db, ctx, item.cycleId));
        if (item.milestoneId !== undefined) to.milestone = item.milestoneId && (await milestoneNamed(db, ctx, item.milestoneId));
        if (item.goalId !== undefined) to.goal = item.goalId && (await goalNamed(db, ctx, item.goalId));
        if (item.estimate !== undefined) to.estimate = item.estimate === null ? null : typedEstimate(current.unit, item.estimate);
        const waits = askedWait(item);
        if (waits !== undefined) to.waitingOn = await waitingOnNamed(db, ctx, waits);
        const changed = CHANGE_FIELDS.filter((f) => to[f] !== undefined && !same(now[f], to[f]));
        const customFields = [];
        for (const [fieldId, raw] of Object.entries(item.customFields ?? {})) {
            // guardrail-allow: n+1 — one check per field named, bounded by the schema (20).
            const { field, holds } = await assertCustomFieldFits(db, ctx, gate, fieldId, raw);
            const held = current.customFields[fieldId] ?? null;
            if (same(held, holds)) continue;
            // guardrail-allow: n+1 — at most two names per field named, bounded by the schema (20).
            customFields.push({ field: { id: field.id, name: field.name }, from: await fieldValueNamed(db, ctx, field, held), to: await fieldValueNamed(db, ctx, field, holds) });
        }
        if (changed.length === 0 && customFields.length === 0) throw badRequest('The work item already reads so: nothing would change.', { reason: 'NOTHING_TO_CHANGE' });
        const proposal = {
            workItem: { id: row.id, key: keyOf(gate), title: now.title },
            ...Object.fromEntries(changed.map((f) => [f, { from: now[f], to: to[f] }])),
            ...(customFields.length > 0 ? { customFields } : {}),
            ...(changed.includes('milestone') || customFields.length > 0 ? { project: { id: gate.projectId } } : {}),
        } as WorkItemChangeProposal;
        await assertChangeFits(db, ctx, current, proposal);
        if ((proposal.description?.from?.length ?? 0) > DESCRIPTION_BEFORE_MAX) {
            throw badRequest('The description is too long for a proposal to replace. Propose a comment instead.', { reason: PM_DESCRIPTION_TOO_LONG });
        }
        return proposal;
    });
}

const HIDDEN = '—';
const hidden = <T extends Named | null>(named: T): T => (named === null ? named : { ...named, id: HIDDEN, name: HIDDEN });

const hiddenValue = <T extends NamedFieldValue | null>(held: T): T => (held === null ? held : { value: HIDDEN, shown: HIDDEN } as T);

/**
 * These new items as one reader is shown them. A proposal goes with the item it would be
 * beneath to another project (8.4c); it was made for the first, whose name, milestones and
 * custom fields stay with whoever sees that one. It can no longer be approved: its parent
 * is of another project. A goal's title is for whoever may read goals.
 */
export async function newWorkItemsShown(db: PrismaTx, ctx: RequestContext, items: readonly WorkItemProposal[]): Promise<readonly WorkItemProposal[]> {
    const v = await visibleProjects(ctx, db);
    const goals = mayReadGoals(ctx);
    return items.map((item) => {
        const { project, milestone, goal, customFields } = item;
        const unseen = !seesProject(v, project.id);
        return {
            ...item,
            ...(unseen ? { project: hidden(project), milestone: hidden(milestone) } : {}),
            ...(customFields && unseen ? { customFields: customFields.map((c) => ({ field: hidden(c.field), to: hiddenValue(c.to) })) } : {}),
            ...(goal && !goals ? { goal: hidden(goal) } : {}),
        };
    });
}

/**
 * These changes as one reader is shown them. A proposal goes with its item to another
 * project (8.4c), and the names of the project it was made in stay with whoever sees that
 * one: its milestones, its custom fields and their values. A goal's title is for whoever
 * may read goals. Such a change can no longer be approved: its item has neither any more.
 */
export async function changesShown(db: PrismaTx, ctx: RequestContext, changes: readonly WorkItemChangeProposal[]): Promise<readonly WorkItemChangeProposal[]> {
    const v = changes.some((c) => c.project) ? await visibleProjects(ctx, db) : null;
    const goals = mayReadGoals(ctx);
    return changes.map((change) => {
        const { project, milestone, goal, customFields } = change;
        const unseen = v !== null && project !== undefined && !seesProject(v, project.id);
        return {
            ...change,
            ...(milestone && unseen ? { milestone: { from: hidden(milestone.from), to: hidden(milestone.to) } } : {}),
            ...(customFields && unseen ? { customFields: customFields.map((c) => ({ field: hidden(c.field), from: hiddenValue(c.from), to: hiddenValue(c.to) })) } : {}),
            ...(goal && !goals ? { goal: { from: hidden(goal.from), to: hidden(goal.to) } } : {}),
        };
    });
}

/** A change beside its item as it is now: what is left to change, and which fields hold neither what it was made against nor what it proposes. */
async function changeBesideItem(db: PrismaTx, ctx: RequestContext, p: WorkItemChangeProposal) {
    const item = await changeableValues(db, ctx, p.workItem.id, askedIn(p));
    const left = CHANGE_FIELDS.filter((f) => p[f] !== undefined && !same(item.now[f], p[f].to));
    const customFields = (p.customFields ?? []).filter(({ field, to }) => !same(item.customFields[field.id], to));
    const change: Change = { ...Object.fromEntries(left.map((f) => [f, p[f]])), ...(customFields.length > 0 ? { customFields } : {}) };
    const moved = {
        fields: left.filter((f) => !same(item.now[f], p[f]!.from)),
        customFieldIds: customFields.filter(({ field, from }) => !same(item.customFields[field.id], from)).map(({ field }) => field.id),
    };
    return { item, change, moved };
}

/** What is left of a change, at the version read. Refused as stale where a field moved to something else. */
async function remainingChange(db: PrismaTx, ctx: RequestContext, p: WorkItemChangeProposal) {
    const { item, change, moved } = await changeBesideItem(db, ctx, p);
    const names = [...moved.fields, ...moved.customFieldIds.map((id) => `cf:${id}`)];
    if (names.length > 0) throw stale(keyOf(item.gate), names);
    return { item, version: item.row.version, change };
}

/** How the trail names a change of each field: by the column that a work item's entry lists, or by an action of its own. */
const IN_TRAIL: Readonly<Record<ChangeField, string>> = {
    status: 'WORK_ITEM_STATE_CHANGED',
    title: 'title',
    description: 'description',
    type: 'typeId',
    priority: 'priority',
    waitingOn: 'WORK_ITEM_WAITING_ON_CHANGED',
    labels: 'labels',
    startDate: 'startDate',
    dueDate: 'dueDate',
    estimate: 'WORK_ITEM_ESTIMATE_CHANGED',
    cycle: 'WORK_ITEM_CYCLE_CHANGED',
    milestone: 'WORK_ITEM_MILESTONE_CHANGED',
    goal: 'goalId',
};

/** Whether the item overtook this change (`ModuleProposalAction.overtaken`). */
export async function workItemChangeOvertaken(ctx: RequestContext, p: WorkItemChangeProposal): Promise<ProposalOvertaken> {
    await assertCanReadWorkItems(ctx, p.workItem.id);
    return runInPmContext(ctx, async (db) => {
        const { change, moved } = await changeBesideItem(db, ctx, p);
        if (Object.keys(change).length === 0) return 'CARRIED_OUT';
        const named = [...moved.fields.map((f) => IN_TRAIL[f]), ...moved.customFieldIds.map((id) => `customField:${id}`)];
        return named.length === 0 ? null : { moved: p.workItem.id, named };
    });
}

/** What is left of a change, once every write of it would take it. */
async function changeThatFits(db: PrismaTx, ctx: RequestContext, p: WorkItemChangeProposal): Promise<Change> {
    const { item, change } = await remainingChange(db, ctx, p);
    await assertChangeFits(db, ctx, item, change);
    // guardrail-allow: n+1 — one check per field proposed, bounded by the schema (20).
    for (const { field, to } of change.customFields ?? []) await assertCustomFieldFits(db, ctx, item.gate, field.id, to?.value ?? null);
    return change;
}

/** The approver is asked for a goal they would name, as they are when they set one by hand; clearing one asks only the item's key. */
const assertMayMakeChange = (ctx: RequestContext, p: WorkItemChangeProposal): Promise<void> => assertMayName(ctx, { goalId: p.goal?.to?.id, cycleId: p.cycle?.to?.id });

export async function assertWorkItemChangeStillStands(ctx: RequestContext, p: WorkItemChangeProposal): Promise<void> {
    await assertCanReadWorkItems(ctx, p.workItem.id);
    await assertMayMakeChange(ctx, p);
    await runInPmContext(ctx, async (db) => {
        await changeThatFits(db, ctx, p);
    });
}

/**
 * Make the change as the approver; one the item already shows is done. A status
 * is the module's own move of it, against the version it was checked on. The rest
 * is ONE transaction with the item's row held, in which each field is set by its
 * own write of the module, with its audit entry: all of it is made or none, since
 * an approval is spent once.
 */
export async function applyProposedWorkItemChange(ctx: RequestContext, p: WorkItemChangeProposal, at: ProposalCarriedOut): Promise<string> {
    const as = await carryingOut(ctx, at);
    const { id } = p.workItem;
    // Asked once the version is read, or the row held: whatever changes the item after it, its assignee too, fails the write or waits.
    const mayStill = async (db: PrismaTx, change: Change) => {
        if (at.automatic && Object.keys(change).length > 0) await assertStillAutomatic(db, as, id, at.automatic);
        return change;
    };
    if (p.status) {
        const { change, version } = await runInPmContext(as, async (db) => {
            const remaining = await remainingChange(db, as, p);
            await mayStill(db, remaining.change);
            return remaining;
        });
        if (change.status) await setWorkItemState(as, id, { stateId: change.status.to.id }, version);
        return id;
    }
    await assertCanEditWorkItems(as, id);
    await assertMayMakeChange(as, p);
    await runInPmContext(
        as,
        async (db) => {
            await WorkItemRepository.lockForWrite(db, as, [id]);
            // Asked whole before the first write: an audit entry is written apart and stays, whatever is refused after it.
            await writeChange(db, as, id, await mayStill(db, await changeThatFits(db, as, p)));
        },
        // Up to 20 custom fields beside the rest, each a write with its audit entry.
        { timeout: 20_000 },
    );
    return id;
}

async function writeChange(db: PrismaTx, ctx: RequestContext, id: string, change: Change): Promise<void> {
    const edit = {
        title: change.title?.to,
        description: change.description?.to,
        typeId: change.type?.to.id,
        priority: change.priority?.to,
        startDate: change.startDate?.to,
        dueDate: change.dueDate?.to,
    };
    if (Object.values(edit).some((value) => value !== undefined)) await editWorkItemInTx(db, ctx, id, edit);
    if (change.labels) await setLabelsInTx(db, ctx, id, idsOf(change.labels.to));
    if (change.cycle) await setCycleInTx(db, ctx, id, { cycleId: change.cycle.to?.id ?? null });
    if (change.milestone) await setMilestoneInTx(db, ctx, id, { milestoneId: change.milestone.to?.id ?? null });
    if (change.goal) await setGoalInTx(db, ctx, id, { goalId: change.goal.to?.id ?? null });
    if (change.estimate) await setEstimateInTx(db, ctx, id, estimateInput(change.estimate.to));
    if (change.waitingOn) {
        const { userId, firmId } = waitsOn(change.waitingOn.to?.id ?? null);
        await setWaitingOnInTx(db, ctx, id, firmId ? { firmId } : { userId });
    }
    // guardrail-allow: n+1 — one write per field approved, bounded by the schema (20).
    for (const { field, to } of change.customFields ?? []) await setCustomFieldInTx(db, ctx, id, field.id, to?.value ?? null);
}

// ─── An assignment ────────────────────────────────────────────────────────

export async function readAssignmentProposal(ctx: RequestContext, item: AssignmentProposalItem): Promise<AssignmentProposal> {
    await assertCanReadWorkItems(ctx);
    const id = await resolveApiWorkItemId(ctx, item.workItem);
    return runInPmContext(ctx, async (db) => {
        const gate = await loadWritableItem(db, ctx, await visibleProjects(ctx, db), id);
        if (gate.assigneeId === item.assigneeId) throw badRequest('The work item already reads so: nothing would change.', { reason: 'NOTHING_TO_CHANGE' });
        await assertAssignable(db, ctx, gate, item.assigneeId);
        return {
            workItem: { id: gate.id, key: keyOf(gate), title: gate.title },
            assignee: {
                from: gate.assigneeId ? await memberNamed(db, ctx, gate.assigneeId) : null,
                to: item.assigneeId ? await memberNamed(db, ctx, item.assigneeId) : null,
            },
        };
    });
}

async function assertAssignable(db: PrismaTx, ctx: RequestContext, item: { typeId: string; projectId: string; stateCategory: string }, assigneeId: string | null): Promise<void> {
    await assertFieldWrite(db, ctx, item, { assigneeId });
    if (assigneeId) await assertActiveMember(db, ctx, item.projectId, assigneeId);
}

/** The version to assign on, or null where the item is assigned so already. */
async function remainingAssignment(db: PrismaTx, ctx: RequestContext, p: AssignmentProposal) {
    const item = await loadWritableItem(db, ctx, await visibleProjects(ctx, db), p.workItem.id);
    const to = p.assignee.to?.id ?? null;
    if (item.assigneeId === to) return { item, to, version: null };
    if (item.assigneeId !== (p.assignee.from?.id ?? null)) throw stale(keyOf(item), ['assignee']);
    return { item, to, version: item.version };
}

export async function assertAssignmentStillStands(ctx: RequestContext, p: AssignmentProposal): Promise<void> {
    await assertCanReadWorkItems(ctx, p.workItem.id);
    await runInPmContext(ctx, async (db) => {
        const { item, to, version } = await remainingAssignment(db, ctx, p);
        if (version !== null) await assertAssignable(db, ctx, item, to);
    });
}

/** Whether the item overtook this assignment (`ModuleProposalAction.overtaken`). */
export async function assignmentOvertaken(ctx: RequestContext, p: AssignmentProposal): Promise<ProposalOvertaken> {
    await assertCanReadWorkItems(ctx, p.workItem.id);
    return runInPmContext(ctx, async (db) => {
        const { assigneeId, id } = await loadWritableItem(db, ctx, await visibleProjects(ctx, db), p.workItem.id);
        if (assigneeId === (p.assignee.to?.id ?? null)) return 'CARRIED_OUT';
        return assigneeId === (p.assignee.from?.id ?? null) ? null : { moved: id, named: ['assigneeId'] };
    });
}

export async function applyProposedAssignment(ctx: RequestContext, p: AssignmentProposal, at: ProposalCarriedOut): Promise<string> {
    const as = await carryingOut(ctx, at);
    const { to, version } = await runInPmContext(as, async (db) => {
        const remaining = await remainingAssignment(db, as, p);
        if (at.automatic && remaining.version !== null) await assertStillAutomatic(db, as, p.workItem.id, at.automatic);
        return remaining;
    });
    if (version !== null) await assignWorkItem(as, p.workItem.id, { assigneeId: to }, version);
    return p.workItem.id;
}

// ─── A comment ────────────────────────────────────────────────────────────

export async function readCommentProposal(ctx: RequestContext, item: CommentProposalItem): Promise<CommentProposal> {
    await assertCanReadWorkItems(ctx);
    const comment = asStored(item.comment);
    if (!comment?.trim()) throw badRequest('A comment needs some text.', { reason: 'COMMENT_EMPTY' });
    const id = await resolveApiWorkItemId(ctx, item.workItem);
    return runInPmReadContext(ctx, async (db) => {
        const workItem = await itemNamed(db, ctx, id);
        const [unknown] = await unknownKeysIn(db, ctx, await visibleProjects(ctx, db), [comment]);
        if (unknown!.length > 0) {
            throw badRequest(`The comment names ${unknown!.join(', ')}, and no work item has that key. Name only a work item that a tool returned to you.`, { reason: PM_COMMENT_UNKNOWN_KEY, keys: unknown });
        }
        return { workItem, comment };
    });
}

export async function assertCommentStillStands(ctx: RequestContext, p: CommentProposal): Promise<void> {
    await assertCanReadWorkItems(ctx, p.workItem.id);
    await runInPmContext(ctx, (db) => itemNamed(db, ctx, p.workItem.id));
}

/** Post the comment as the approver's own, once. */
export async function makeProposedComment(ctx: RequestContext, p: CommentProposal, at: ProposalCarriedOut): Promise<string> {
    await assertCanCommentOnWorkItems(ctx, p.workItem.id);
    const as = await carryingOut(ctx, at);
    const { proposalId, automatic } = at;
    const made = await runInPmContext(as, (db) => PmProposalResultRepository.find(db, as, proposalId));
    if (made?.commentId) return made.commentId;
    const comment = await addComment(as, p.workItem.id, { body: p.comment }, {
        first: automatic ? (db) => assertStillAutomatic(db, as, p.workItem.id, automatic, { hold: true }) : undefined,
        inTx: (db, created) => PmProposalResultRepository.record(db, as, proposalId, { workItemId: p.workItem.id, commentId: created.id, automaticAgentId: automatic?.agentId }),
    });
    return comment.id;
}
