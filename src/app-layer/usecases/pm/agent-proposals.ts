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
import { assertCanCommentOnWorkItems, assertCanCreateWorkItem, assertCanReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { cycleLabel } from '@/app-layer/domain/pm/cycle';
import { isClosedCategory } from '@/app-layer/domain/pm/workflow-state';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { PmProposalResultRepository } from '@/app-layer/repositories/pm/PmProposalResultRepository';
import { LabelRepository } from '@/app-layer/repositories/pm/LabelRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { WorkItemRepository, type WorkItemPatch } from '@/app-layer/repositories/pm/WorkItemRepository';
import { WorkItemTypeRepository } from '@/app-layer/repositories/pm/WorkItemTypeRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import type { ProposalCarriedOut } from '@/lib/modules/agent-proposal-types';
import { DESCRIPTION_BEFORE_MAX } from '@/lib/modules/pm/agent-proposals';
import type {
    AssignmentProposal,
    AssignmentProposalItem,
    CommentProposal,
    CommentProposalItem,
    Named,
    NamedWorkItem,
    WorkItemChangeProposal,
    WorkItemChangeProposalItem,
    WorkItemProposal,
    WorkItemProposalItem,
} from '@/lib/modules/pm/agent-proposals';
import { plainTextToItemText } from '@/lib/pm/convert-plain-text';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { resolveApiWorkItemId } from './api-v1';
import { assertCycleTakesItems } from './cycle';
import { assertStillAutomatic } from './delegate-automatic';
import { assertFieldWrite, checkCreate, ESTIMATE_UNIT_IF_RULED, loadFieldSet } from './field-set';
import { assertMilestoneOfProject } from './milestone';
import {
    assertActiveMember,
    assertEditFits,
    assertLabelsUsable,
    assertParentAllowed,
    assertStateMove,
    assignWorkItem,
    createWorkItemInTx,
    inCreateTurn,
    setWorkItemState,
    startingState,
    updateWorkItem,
} from './work-item';
import { assertReviewAllowsDone } from './work-item-review-defaults';
import { addComment } from './work-item-collab';
import { lockWorkItemGraph } from './work-item-graph-lock';
import { assertProjectWritable, assertStartNotAfterDue, dateOnly, keyOf, loadWritableItem, parseDateOnly } from './work-item-shared';

/** 409: a value the change was made against is no longer what the item holds. */
export const PM_PROPOSAL_STALE = 'PM_PROPOSAL_STALE' as const;
/** 409: the description holds formatting, which a proposal's plain text would drop without saying so. */
export const PM_DESCRIPTION_FORMATTED = 'PM_DESCRIPTION_FORMATTED' as const;

/** 400: the description is longer than a reviewer is shown whole beside the new one. */
export const PM_DESCRIPTION_TOO_LONG = 'PM_DESCRIPTION_TOO_LONG' as const;

/** The approver's context, or that of the person the agent works for where nobody decided, marked with the proposal it carries out. */
const carryingOut = (ctx: RequestContext, { proposalId: agentProposalId, automatic }: ProposalCarriedOut): RequestContext => ({
    ...ctx,
    pmVia: automatic ? { via: 'agent-automatic', agentProposalId, agentId: automatic.agentId } : { via: 'agent-proposal', agentProposalId },
});

/** A text as the queue stores it, so what an item holds now compares with what a proposal read. */
const asStored = (text: string | null | undefined): string | null => (text ? sanitizePlainText(text) : null) || null;

const stale = (key: string, fields: readonly string[]): ConflictError =>
    new ConflictError(`${key} changed since this was proposed. Reject the proposal and ask again.`, { reason: PM_PROPOSAL_STALE, fields: [...fields] });

/** A member of the workspace by the name a reviewer knows them by. */
async function memberNamed(db: PrismaTx, ctx: RequestContext, userId: string): Promise<Named> {
    const contact = (await PmMemberRepository.contactsOf(db, ctx, [userId])).get(userId);
    return { id: userId, name: contact?.name ?? contact?.email ?? userId };
}

// ─── A new work item ──────────────────────────────────────────────────────

/** A proposed work item with every id named, or the refusal its create would give. */
export async function readWorkItemProposal(ctx: RequestContext, item: WorkItemProposalItem): Promise<WorkItemProposal> {
    await assertCanReadWorkItems(ctx);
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
        };
        // Decision 77: a proposal is checked against its type's field set when it is made.
        const fieldSet = await loadFieldSet(db, ctx, type.id, project.id, ESTIMATE_UNIT_IF_RULED);
        checkCreate(fieldSet, { ...wanted, labelIds, waitingOnUserId: null, goalId: null, estimate: null, customFields: {} }, { open: !isClosedCategory(state.category) });
        assertStartNotAfterDue(wanted.startDate, wanted.dueDate);
        if (labelIds.length > 0) await assertLabelsUsable(db, ctx, labelIds, project.teamId);
        if (parentId) await assertParentAllowed(db, ctx, v, parentId, { projectId: project.id, subtreeHeight: 0 });
        const cycle = wanted.cycleId ? await assertCycleTakesItems(db, ctx, wanted.cycleId, project.teamId) : null;
        const milestone = wanted.milestoneId ? await assertMilestoneOfProject(db, ctx, wanted.milestoneId, project.id) : null;
        if (wanted.assigneeId) await assertActiveMember(db, ctx, wanted.assigneeId);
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
        };
    });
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
});

/** Refuse a proposed work item the approver could no longer make as it reads. */
export async function assertWorkItemProposalStillStands(ctx: RequestContext, p: WorkItemProposal): Promise<void> {
    const { stateId, parentId, ...item } = createInputOf(p);
    await readWorkItemProposal(ctx, { ...item, statusId: stateId, parent: parentId });
}

/** Make the proposed work item as the approver, once. */
export async function makeProposedWorkItem(ctx: RequestContext, p: WorkItemProposal, at: ProposalCarriedOut): Promise<string> {
    await assertCanCreateWorkItem(ctx);
    const as = carryingOut(ctx, at);
    const input = createInputOf(p);
    return inCreateTurn(as, input, async (db) => {
        const made = await PmProposalResultRepository.find(db, as, at.proposalId);
        if (made) return made.workItemId;
        if (at.automatic) {
            // The graph's turn before any row, as every create beneath an item takes it.
            if (p.parent) await lockWorkItemGraph(db, as.tenantId);
            await assertStillAutomatic(db, as, p.parent?.id ?? null, at.automatic, { hold: true });
        }
        const { id } = await createWorkItemInTx(db, as, input);
        await PmProposalResultRepository.record(db, as, at.proposalId, { workItemId: id, automaticAgentId: at.automatic?.agentId });
        return id;
    });
}

// ─── A change of a work item ──────────────────────────────────────────────

type ChangeField = Exclude<keyof WorkItemChangeProposal, 'workItem'>;

/** The item's values a change may name, as a proposal stores them. */
async function changeableValues(db: PrismaTx, ctx: RequestContext, id: string) {
    const v = await visibleProjects(ctx, db);
    const gate = await loadWritableItem(db, ctx, v, id);
    const row = await WorkItemRepository.getById(db, ctx, v, id);
    if (!row) throw notFound('Work item not found');
    return {
        v,
        gate,
        row,
        now: {
            title: asStored(row.title) ?? row.title,
            description: asStored(row.description),
            type: { id: row.type.id, name: row.type.name },
            priority: row.priority,
            startDate: dateOnly(row.startDate),
            dueDate: dateOnly(row.dueDate),
            status: { id: row.state.id, name: row.state.name },
        },
    };
}

type Changeable = Awaited<ReturnType<typeof changeableValues>>;

const same = (a: unknown, b: unknown): boolean => {
    const key = (x: unknown) => (x && typeof x === 'object' ? (x as { id: string }).id : (x ?? null));
    return key(a) === key(b);
};

/** The columns a change writes, for the edit's own checks and for the edit. */
function patchOf(p: Partial<WorkItemChangeProposal>): WorkItemPatch {
    return {
        ...(p.title ? { title: p.title.to } : {}),
        ...(p.description ? { description: p.description.to } : {}),
        ...(p.type ? { typeId: p.type.to.id } : {}),
        ...(p.priority ? { priority: p.priority.to } : {}),
        ...(p.startDate ? { startDate: parseDateOnly(p.startDate.to) } : {}),
        ...(p.dueDate ? { dueDate: parseDateOnly(p.dueDate.to) } : {}),
    };
}

/** What the change's own write refuses: the edit's checks, or the status's. */
async function assertChangeFits(db: PrismaTx, ctx: RequestContext, item: Changeable, p: Partial<WorkItemChangeProposal>): Promise<void> {
    if (p.status) {
        const { from, to } = await assertStateMove(db, ctx, item.gate, p.status.to.id);
        await assertReviewAllowsDone(db, ctx, [{ item: item.gate, fromCategory: from.category, toCategory: to.category }]);
    }
    const patch = patchOf(p);
    if (Object.keys(patch).length === 0) return;
    if (patch.description !== undefined && !isPlain(item.row)) {
        throw new ConflictError('The description holds formatting that a proposal cannot keep. Propose a comment instead.', { reason: PM_DESCRIPTION_FORMATTED });
    }
    await assertEditFits(db, ctx, item.v, item.gate, patch);
}

/** Whether the description is what its plain text alone would make: no formatting, no picture, no mention. */
function isPlain(row: { description: string | null; descriptionJson: string | null }): boolean {
    if (!row.description || !row.descriptionJson) return true;
    return JSON.stringify(JSON.parse(row.descriptionJson)) === JSON.stringify(plainTextToItemText(row.description));
}

/** A proposed change, each field from what the item holds to what is proposed; a field that would not change is left out. */
export async function readWorkItemChangeProposal(ctx: RequestContext, item: WorkItemChangeProposalItem): Promise<WorkItemChangeProposal> {
    await assertCanReadWorkItems(ctx);
    const id = await resolveApiWorkItemId(ctx, item.workItem);
    return runInPmContext(ctx, async (db) => {
        const current = await changeableValues(db, ctx, id);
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
        const changed = (Object.keys(to) as ChangeField[]).filter((f) => !same(now[f], to[f]));
        if (changed.length === 0) throw badRequest('The work item already reads so: nothing would change.', { reason: 'NOTHING_TO_CHANGE' });
        const proposal = {
            workItem: { id: row.id, key: keyOf(gate), title: now.title },
            ...Object.fromEntries(changed.map((f) => [f, { from: now[f], to: to[f] }])),
        } as WorkItemChangeProposal;
        await assertChangeFits(db, ctx, current, proposal);
        if ((proposal.description?.from?.length ?? 0) > DESCRIPTION_BEFORE_MAX) {
            throw badRequest('The description is too long for a proposal to replace. Propose a comment instead.', { reason: PM_DESCRIPTION_TOO_LONG });
        }
        return proposal;
    });
}

/**
 * What is left of a change: the fields the item does not already show, at the
 * version read. Refused as stale where the item holds neither what the change
 * was made against nor what it proposes.
 */
async function remainingChange(db: PrismaTx, ctx: RequestContext, p: WorkItemChangeProposal) {
    const item = await changeableValues(db, ctx, p.workItem.id);
    const { workItem: _named, ...fields } = p;
    void _named;
    const left = (Object.keys(fields) as ChangeField[]).filter((f) => fields[f] !== undefined && !same(item.now[f], fields[f].to));
    const moved = left.filter((f) => !same(item.now[f], fields[f]!.from));
    if (moved.length > 0) throw stale(keyOf(item.gate), moved);
    return { item, version: item.row.version, change: Object.fromEntries(left.map((f) => [f, fields[f]])) as Partial<WorkItemChangeProposal> };
}

export async function assertWorkItemChangeStillStands(ctx: RequestContext, p: WorkItemChangeProposal): Promise<void> {
    await assertCanReadWorkItems(ctx, p.workItem.id);
    await runInPmContext(ctx, async (db) => {
        const { item, change } = await remainingChange(db, ctx, p);
        await assertChangeFits(db, ctx, item, change);
    });
}

/** Make the change as the approver, against the version it was checked on; a change the item already shows is done. */
export async function applyProposedWorkItemChange(ctx: RequestContext, p: WorkItemChangeProposal, at: ProposalCarriedOut): Promise<string> {
    const as = carryingOut(ctx, at);
    const { id } = p.workItem;
    const { change, version } = await runInPmContext(as, async (db) => {
        const remaining = await remainingChange(db, as, p);
        // After the version was read: whatever changes the item from here on, its assignee too, fails the write below.
        if (at.automatic && Object.keys(remaining.change).length > 0) await assertStillAutomatic(db, as, id, at.automatic);
        return remaining;
    });
    if (change.status) {
        await setWorkItemState(as, id, { stateId: change.status.to.id }, version);
    } else if (Object.keys(change).length > 0) {
        const fields = {
            title: change.title?.to,
            description: change.description?.to,
            typeId: change.type?.to.id,
            priority: change.priority?.to,
            startDate: change.startDate?.to,
            dueDate: change.dueDate?.to,
        };
        await updateWorkItem(as, id, fields, version);
    }
    return id;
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
    if (assigneeId) await assertActiveMember(db, ctx, assigneeId);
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

export async function applyProposedAssignment(ctx: RequestContext, p: AssignmentProposal, at: ProposalCarriedOut): Promise<string> {
    const as = carryingOut(ctx, at);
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
    return runInPmReadContext(ctx, async (db) => ({ workItem: await itemNamed(db, ctx, id), comment }));
}

export async function assertCommentStillStands(ctx: RequestContext, p: CommentProposal): Promise<void> {
    await assertCanReadWorkItems(ctx, p.workItem.id);
    await runInPmContext(ctx, (db) => itemNamed(db, ctx, p.workItem.id));
}

/** Post the comment as the approver's own, once. */
export async function makeProposedComment(ctx: RequestContext, p: CommentProposal, at: ProposalCarriedOut): Promise<string> {
    await assertCanCommentOnWorkItems(ctx, p.workItem.id);
    const as = carryingOut(ctx, at);
    const { proposalId, automatic } = at;
    const made = await runInPmContext(as, (db) => PmProposalResultRepository.find(db, as, proposalId));
    if (made?.commentId) return made.commentId;
    const comment = await addComment(as, p.workItem.id, { body: p.comment }, {
        first: automatic ? (db) => assertStillAutomatic(db, as, p.workItem.id, automatic, { hold: true }) : undefined,
        inTx: (db, created) => PmProposalResultRepository.record(db, as, proposalId, { workItemId: p.workItem.id, commentId: created.id, automaticAgentId: automatic?.agentId }),
    });
    return comment.id;
}
