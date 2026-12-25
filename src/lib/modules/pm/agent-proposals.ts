/**
 * The PM module's proposal actions (Islestone module 6.2b; its ADR 0003
 * sections 4 and 8).
 *
 * In a workspace that holds the module an agent may propose a new work item, a
 * change of one, who it is assigned to, and a comment on it. Each joins the ONE
 * review queue; nothing is written until a person approves it, and approving
 * runs the module's own write as that person, with the key the write asks of
 * anybody (`pm_work_items.create`, `.edit`, `.assign`, `.comment`). A change
 * shows the reviewer what the item holds beside what is proposed, and is
 * refused where that has changed since. The one exception is the Owner's to
 * make, for one agent and one tool (6.3e, `automaticWrites` below).
 *
 * A type's field set is asked when the proposal is made (Islestone's owner
 * decision 77): one that leaves a required field empty is refused to the agent,
 * by the fields' names, rather than to the person who would approve it.
 *
 * What a proposal names is read when it is made, as the agent may see it, and
 * its names are stored for the reviewer; ids decide. The reads and the writes
 * are `src/app-layer/usecases/pm/agent-proposals.ts`, loaded only when a
 * proposal is made or approved, because the review surfaces read this list for
 * its schemas and fields. The tool names and keys are copied into the leaf
 * catalogues, which a unit test holds equal to this list. Nothing here may load
 * a model SDK or any runtime code of the engine.
 */
import { z } from 'zod';

import type { ModuleAutomaticWrites, ModuleProposalAction, ModuleProposalReviewField } from '../agent-proposal-types';

const PRIORITIES = ['NONE', 'URGENT', 'HIGH', 'MEDIUM', 'LOW'] as const;
const TITLE_MAX = 500;
/** An agent's description or comment. The item's own text may be longer: `DESCRIPTION_BEFORE_MAX`. */
const TEXT_MAX = 10_000;
/** The longest description a proposal may replace: the reviewer reads it whole beside the new one. */
export const DESCRIPTION_BEFORE_MAX = 20_000;
const LABELS_MAX = 20;

const id = z.string().min(1).max(64);
/** A work item by its id or its key (`ENG-12`). */
const workItemRef = z.string().min(1).max(64);
const name = z.string().min(1).max(500);
const title = z.string().min(1).max(TITLE_MAX);
const text = z.string().max(TEXT_MAX);
const day = z.iso.date();
const priority = z.enum(PRIORITIES);

const named = z.object({ id, name }).strict();
const namedWorkItem = z.object({ id, key: z.string().min(1).max(64), title: name }).strict();
export type Named = z.infer<typeof named>;
export type NamedWorkItem = z.infer<typeof namedWorkItem>;

const READ_WORK_ITEMS = { resource: 'pm_work_items', action: 'read' } as const;

const itemName = (w: NamedWorkItem) => `${w.key} ${w.title}`;
/** The item a proposal is about: named on both sides, since it is not what changes. */
const about = (w: NamedWorkItem): ModuleProposalReviewField => ({ field: 'workItem', before: itemName(w), value: itemName(w) });

const usecases = () => import('@/app-layer/usecases/pm/agent-proposals');

/**
 * What an agent may make by itself (6.3e): each of these, on the item it was
 * handed or beneath it, for the item's assignee who handed it over. Who that is
 * stands in the item's session (`usecases/pm/delegate-automatic.ts`).
 */
const automaticWrites = <Stored extends Record<string, unknown>>(leaves: (stored: Stored) => readonly unknown[]): ModuleAutomaticWrites<Stored> => ({
    standing: async (ctx, stored, by) => (await import('@/app-layer/usecases/pm/delegate-automatic')).automaticStanding(ctx, proposalSubject(stored), by),
    // By what each would leave behind, told by ids: the names a proposal carries for its reviewer may have changed
    // since. A change counts too. The item may read as before because a person undid it, and the agent does not
    // undo that by itself.
    repeats: (stored, earlier) => JSON.stringify(leaves(stored)) === JSON.stringify(leaves(earlier)),
});

// ─── A new work item ──────────────────────────────────────────────────────

const WorkItemItem = z
    .object({
        projectId: id,
        typeId: id,
        title,
        description: text.nullable().optional(),
        statusId: id.nullable().optional(),
        priority: priority.optional(),
        assigneeId: id.nullable().optional(),
        parent: workItemRef.nullable().optional(),
        labelIds: z.array(id).max(LABELS_MAX).optional(),
        startDate: day.nullable().optional(),
        dueDate: day.nullable().optional(),
        cycleId: id.nullable().optional(),
        milestoneId: id.nullable().optional(),
    })
    .strict();
export type WorkItemProposalItem = z.infer<typeof WorkItemItem>;

const WorkItemStored = z
    .object({
        project: named,
        type: named,
        title,
        description: text.nullable(),
        /** NULL: the team's default. */
        status: named.nullable(),
        priority,
        assignee: named.nullable(),
        parent: namedWorkItem.nullable(),
        labels: z.array(named).max(LABELS_MAX),
        startDate: day.nullable(),
        dueDate: day.nullable(),
        cycle: named.nullable(),
        milestone: named.nullable(),
    })
    .strict();
export type WorkItemProposal = z.infer<typeof WorkItemStored>;

/** What a proposed work item would be, without the names its reviewer is shown. */
const idsOf = ({ project, type, status, assignee, parent, labels, cycle, milestone, ...own }: WorkItemProposal) => [
    own.title,
    own.description,
    own.priority,
    own.startDate,
    own.dueDate,
    ...[project, type, status, assignee, parent, cycle, milestone].map((named) => named?.id ?? null),
    ...labels.map((l) => l.id),
];

const workItemAction: ModuleProposalAction<WorkItemProposalItem, WorkItemProposal> = {
    action: 'work_item',
    toolName: 'pm_propose_work_item',
    description:
        'Propose one or more WORK ITEMS for human approval (NOT created). Each item: ' +
        'projectId, typeId and title (required, max 500 characters); optional ' +
        'description (plain text, max 10000), statusId (of the project’s team; its ' +
        'default when absent), priority (NONE, URGENT, HIGH, MEDIUM or LOW), assigneeId ' +
        '(a member), parent (a work item of the same project, by id or key), labelIds ' +
        '(max 20), startDate and dueDate (YYYY-MM-DD), cycleId and milestoneId. Read the ' +
        'ids with pm_get_setup, pm_list_projects, pm_list_cycles and pm_list_milestones, ' +
        'and look with pm_search first, so the work is not proposed twice. A type may ' +
        'require some fields: the refusal names them. Returns pending proposal ids.',
    itemNoun: 'work item',
    permissionKey: 'pm_work_items.create',
    resourceScope: READ_WORK_ITEMS,
    mirrors: 'POST /api/t/:slug/pm/work-items',
    itemSchema: WorkItemItem,
    storedSchema: WorkItemStored,
    prepare: async (ctx, item) => (await usecases()).readWorkItemProposal(ctx, item),
    check: async (ctx, stored) => (await usecases()).assertWorkItemProposalStillStands(ctx, stored),
    reviewFields: (p) => [
        { field: 'title', value: p.title },
        { field: 'project', value: p.project.name },
        { field: 'type', value: p.type.name },
        { field: 'status', value: p.status?.name ?? null },
        { field: 'priority', value: shownPriority(p.priority) },
        { field: 'assignee', value: p.assignee?.name ?? null },
        { field: 'parent', value: p.parent ? itemName(p.parent) : null },
        { field: 'labels', value: p.labels.length > 0 ? p.labels.map((l) => l.name).join(', ') : null },
        { field: 'startDate', value: p.startDate },
        { field: 'dueDate', value: p.dueDate },
        { field: 'cycle', value: p.cycle?.name ?? null },
        { field: 'milestone', value: p.milestone?.name ?? null },
        { field: 'description', value: p.description },
    ],
    apply: async (ctx, stored, at) => ({ entityId: await (await usecases()).makeProposedWorkItem(ctx, stored, at) }),
    automatic: automaticWrites(idsOf),
};

// ─── A change of a work item ──────────────────────────────────────────────

const WorkItemChangeItem = z
    .object({
        workItem: workItemRef,
        title: title.optional(),
        description: text.nullable().optional(),
        typeId: id.optional(),
        priority: priority.optional(),
        startDate: day.nullable().optional(),
        dueDate: day.nullable().optional(),
        statusId: id.optional(),
    })
    .strict()
    .refine(({ workItem: _item, ...fields }) => Object.values(fields).some((v) => v !== undefined), { message: 'Name at least one field to change.' })
    .refine(({ workItem: _item, statusId, ...fields }) => statusId === undefined || Object.values(fields).every((v) => v === undefined), {
        message: 'A status change is a proposal of its own: send statusId alone, then the other fields.',
    });
export type WorkItemChangeProposalItem = z.infer<typeof WorkItemChangeItem>;

const change = <From extends z.ZodType, To extends z.ZodType>(from: From, to: To) => z.object({ from, to }).strict().optional();

const WorkItemChangeStored = z
    .object({
        workItem: namedWorkItem,
        title: change(name, title),
        description: change(z.string().max(DESCRIPTION_BEFORE_MAX).nullable(), text.nullable()),
        type: change(named, named),
        priority: change(priority, priority),
        startDate: change(day.nullable(), day.nullable()),
        dueDate: change(day.nullable(), day.nullable()),
        status: change(named, named),
    })
    .strict();
export type WorkItemChangeProposal = z.infer<typeof WorkItemChangeStored>;

const CHANGE_FIELDS = ['status', 'title', 'type', 'priority', 'startDate', 'dueDate', 'description'] as const;

const shown = (value: string | Named | null): string | null => (value !== null && typeof value === 'object' ? value.name : value);
const idOf = (value: string | Named | null): string | null => (value !== null && typeof value === 'object' ? value.id : value);
/** No priority reads as an empty line, on either side. */
const shownPriority = (value: string): string | null => (value === 'NONE' ? null : value);

const workItemChangeAction: ModuleProposalAction<WorkItemChangeProposalItem, WorkItemChangeProposal> = {
    action: 'work_item_change',
    toolName: 'pm_propose_work_item_change',
    description:
        'Propose a CHANGE of one or more existing work items for human approval (NOT ' +
        'changed). Each item: workItem (required, an id or a key such as ENG-12) and at ' +
        'least one of title, description (plain text; it replaces the whole text), typeId, ' +
        'priority (NONE, URGENT, HIGH, MEDIUM or LOW), startDate and dueDate (YYYY-MM-DD, ' +
        'or null to clear); or statusId, alone. Name only what should change. Read the item ' +
        'with pm_get_work_item first: a change is refused when what it would replace has ' +
        'changed since. Who it is assigned to is pm_propose_assignment. Returns pending ' +
        'proposal ids.',
    itemNoun: 'work item change',
    permissionKey: 'pm_work_items.edit',
    resourceScope: READ_WORK_ITEMS,
    mirrors: 'PATCH /api/t/:slug/pm/work-items/:id',
    itemSchema: WorkItemChangeItem,
    storedSchema: WorkItemChangeStored,
    prepare: async (ctx, item) => (await usecases()).readWorkItemChangeProposal(ctx, item),
    check: async (ctx, stored) => (await usecases()).assertWorkItemChangeStillStands(ctx, stored),
    reviewFields: (p) => [
        about(p.workItem),
        ...CHANGE_FIELDS.flatMap((field): ModuleProposalReviewField[] => {
            if (field === 'priority') return p.priority ? [{ field, before: shownPriority(p.priority.from), value: shownPriority(p.priority.to) }] : [];
            const c = p[field];
            return c ? [{ field, before: shown(c.from), value: shown(c.to) }] : [];
        }),
    ],
    apply: async (ctx, stored, at) => ({ entityId: await (await usecases()).applyProposedWorkItemChange(ctx, stored, at) }),
    automatic: automaticWrites((p) => [p.workItem.id, ...CHANGE_FIELDS.flatMap((field) => (p[field] ? [[field, idOf(p[field].to)]] : []))]),
};

// ─── An assignment ────────────────────────────────────────────────────────

const AssignmentItem = z.object({ workItem: workItemRef, assigneeId: id.nullable() }).strict();
export type AssignmentProposalItem = z.infer<typeof AssignmentItem>;

const AssignmentStored = z.object({ workItem: namedWorkItem, assignee: z.object({ from: named.nullable(), to: named.nullable() }).strict() }).strict();
export type AssignmentProposal = z.infer<typeof AssignmentStored>;

const assignmentAction: ModuleProposalAction<AssignmentProposalItem, AssignmentProposal> = {
    action: 'assignment',
    toolName: 'pm_propose_assignment',
    description:
        'Propose who one or more work items are assigned to, for human approval (NOT ' +
        'assigned). Each item: workItem (required, an id or a key such as ENG-12) and ' +
        'assigneeId (required, a member’s id from pm_get_setup, or null to leave it with ' +
        'nobody). Returns pending proposal ids.',
    itemNoun: 'assignment',
    permissionKey: 'pm_work_items.assign',
    resourceScope: READ_WORK_ITEMS,
    mirrors: 'PUT /api/t/:slug/pm/work-items/:id/assignee',
    itemSchema: AssignmentItem,
    storedSchema: AssignmentStored,
    prepare: async (ctx, item) => (await usecases()).readAssignmentProposal(ctx, item),
    check: async (ctx, stored) => (await usecases()).assertAssignmentStillStands(ctx, stored),
    reviewFields: (p) => [about(p.workItem), { field: 'assignee', before: shown(p.assignee.from), value: shown(p.assignee.to) }],
    apply: async (ctx, stored, at) => ({ entityId: await (await usecases()).applyProposedAssignment(ctx, stored, at) }),
    automatic: automaticWrites((p) => [p.workItem.id, idOf(p.assignee.to)]),
};

// ─── A comment ────────────────────────────────────────────────────────────

const CommentItem = z.object({ workItem: workItemRef, comment: z.string().min(1).max(TEXT_MAX) }).strict();
export type CommentProposalItem = z.infer<typeof CommentItem>;

const CommentStored = z.object({ workItem: namedWorkItem, comment: z.string().min(1).max(TEXT_MAX) }).strict();
export type CommentProposal = z.infer<typeof CommentStored>;

const commentAction: ModuleProposalAction<CommentProposalItem, CommentProposal> = {
    action: 'comment',
    toolName: 'pm_propose_comment',
    description:
        'Propose a COMMENT on one or more work items for human approval (NOT posted). Each ' +
        'item: workItem (required, an id or a key such as ENG-12) and comment (required, ' +
        'plain text, max 10000 characters). Whoever approves it posts it as their own, so ' +
        'write it to be read as theirs, and name the work items it relies on. It notifies ' +
        'nobody by name. Returns pending proposal ids.',
    itemNoun: 'comment',
    permissionKey: 'pm_work_items.comment',
    resourceScope: READ_WORK_ITEMS,
    mirrors: 'POST /api/t/:slug/pm/work-items/:id/comments',
    itemSchema: CommentItem,
    storedSchema: CommentStored,
    prepare: async (ctx, item) => (await usecases()).readCommentProposal(ctx, item),
    check: async (ctx, stored) => (await usecases()).assertCommentStillStands(ctx, stored),
    reviewFields: (p) => [
        { field: 'workItem', value: itemName(p.workItem) },
        { field: 'comment', value: p.comment },
    ],
    apply: async (ctx, stored, at) => ({ entityId: await (await usecases()).makeProposedComment(ctx, stored, at) }),
    automatic: automaticWrites((p) => [p.workItem.id, p.comment]),
};

/** What a stored proposal is about: an item there is, or, for one it would make, the project and the item it would stand beneath. */
export type ProposalSubject =
    | { readonly workItemId: string }
    | { readonly projectId: string; readonly parentId: string | null };

/** The subject of a payload one of these actions stored, as its `storedSchema` read it. */
export function proposalSubject(stored: Readonly<Record<string, unknown>>): ProposalSubject {
    const { workItem, project, parent } = stored as Partial<CommentProposal & WorkItemProposal>;
    if (workItem) return { workItemId: workItem.id };
    return { projectId: project?.id ?? '', parentId: parent?.id ?? null };
}

/** Every proposal action the module declares, in the order a catalogue lists them. */
export const PM_AGENT_PROPOSALS: readonly ModuleProposalAction[] = [
    workItemAction as unknown as ModuleProposalAction,
    workItemChangeAction as unknown as ModuleProposalAction,
    assignmentAction as unknown as ModuleProposalAction,
    commentAction as unknown as ModuleProposalAction,
];
