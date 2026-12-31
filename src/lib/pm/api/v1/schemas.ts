/**
 * The PM public API v1's response and request shapes (Islestone module A37b;
 * Islestone's `src/lib/api/v1/schemas.ts`, same licensor; its owner decisions
 * 642 and 644). Every shape the serializer answers is declared here once,
 * registered in `v1Schemas` under its component name, and read by the OpenAPI
 * builder (`scripts/openapi-pm-v1.ts`) through `z.toJSONSchema`.
 *
 * The words are the pages': a workflow state is a **status** (`statusId`,
 * `statusCategory`), a person is a **member**, and no shape carries `tenantId`,
 * `stateId` or `workspaceId`. Date-only fields are `YYYY-MM-DD`; times are
 * ISO-8601 UTC.
 *
 * A field may be added to a shape; none is removed or changed in v1.
 */
import { z } from 'zod';

import { PM_API_KEY_SCOPES } from '@/lib/modules/pm/contract/api-keys';
import { DUE_FILTERS } from '@/app-layer/domain/pm/work-item-due';

/** The registry the OpenAPI builder reads: one entry a component. */
export const v1Schemas = z.registry<{ id: string }>();

function component<T extends z.ZodType>(id: string, schema: T): T {
    v1Schemas.add(schema as z.ZodType, { id });
    return schema;
}

const Id = z.string().min(1);
const DateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Timestamp = z.string();

export const StatusCategory = z.enum(['BACKLOG', 'UNSTARTED', 'STARTED', 'DONE', 'CANCELLED']);
export const Priority = z.enum(['NONE', 'URGENT', 'HIGH', 'MEDIUM', 'LOW']);
const ScopeName = z.enum(PM_API_KEY_SCOPES);

/** An item-text document: a Tiptap JSON document of the item-text node set. */
export const ItemTextDocument = component(
    'ItemTextDocument',
    z.object({ type: z.literal('doc'), content: z.array(z.record(z.string(), z.unknown())).optional() }).loose(),
);

export const PageInfo = component(
    'PageInfo',
    z.object({ hasNextPage: z.boolean(), nextCursor: z.string().optional() }),
);

export const ErrorResponse = component(
    'Error',
    z.object({
        error: z.object({
            code: z.string(),
            message: z.string(),
            requestId: z.string().optional(),
            details: z.unknown().optional(),
        }),
    }),
);

export const Workspace = component(
    'Workspace',
    z.object({
        slug: z.string(),
        name: z.string(),
        key: z.object({
            id: Id,
            scopes: z.array(ScopeName),
            /** `null`: the key has no expiry. */
            expiresAt: Timestamp.nullable(),
            /** `null`: every project its person sees; else the projects it is limited to. */
            projectIds: z.array(Id).nullable(),
        }),
    }),
);

export const Project = component(
    'Project',
    z.object({
        id: Id,
        name: z.string(),
        keyPrefix: z.string(),
        teamId: Id,
        dueDate: DateOnly.nullable(),
        archivedAt: Timestamp.nullable(),
        version: z.number().int(),
        createdAt: Timestamp,
        updatedAt: Timestamp,
    }),
);

export const Milestone = component(
    'Milestone',
    z.object({
        id: Id,
        projectId: Id,
        name: z.string(),
        dueDate: DateOnly.nullable(),
        progress: z.object({ scope: z.number().int(), done: z.number().int() }),
        late: z.boolean(),
    }),
);

export const CustomField = component(
    'CustomField',
    z.object({
        id: Id,
        projectId: Id,
        name: z.string(),
        type: z.enum(['TEXT', 'NUMBER', 'SELECT', 'MULTI_SELECT', 'DATE', 'PERSON', 'URL', 'CHECKBOX']),
        archived: z.boolean(),
        options: z.array(z.object({ id: Id, name: z.string(), color: z.string().nullable(), archived: z.boolean() })),
    }),
);

export const Team = component(
    'Team',
    z.object({ id: Id, name: z.string(), createdAt: Timestamp, updatedAt: Timestamp }),
);

export const Status = component(
    'Status',
    z.object({
        id: Id,
        teamId: Id,
        name: z.string(),
        category: StatusCategory,
        isDefault: z.boolean(),
        /** The status's place in its team's workflow, from 0. */
        position: z.number().int(),
        archivedAt: Timestamp.nullable(),
    }),
);

export const WorkItemType = component(
    'WorkItemType',
    z.object({ id: Id, name: z.string(), icon: z.string().nullable(), color: z.string().nullable(), archivedAt: Timestamp.nullable() }),
);

export const Label = component(
    'Label',
    z.object({ id: Id, teamId: Id.nullable(), name: z.string(), color: z.string().nullable() }),
);

export const Cycle = component(
    'Cycle',
    z.object({
        id: Id,
        teamId: Id,
        number: z.number().int(),
        name: z.string().nullable(),
        startsOn: DateOnly,
        endsOn: DateOnly,
        status: z.enum(['upcoming', 'current', 'ended', 'completed']),
        completedAt: Timestamp.nullable(),
        counts: z.object({ scope: z.number().int(), started: z.number().int(), completed: z.number().int() }),
    }),
);

export const Member = component(
    'Member',
    z.object({
        id: Id,
        name: z.string().nullable(),
        email: z.string(),
        role: z.enum(['OWNER', 'ADMIN', 'MEMBER', 'VIEWER', 'GUEST']),
    }),
);

/**
 * The agent that made the item, or wrote the comment, with nobody approving it: the person
 * beside it is whom it did so for. Null for everything else, also for what somebody approved.
 * `name` is null once the agent is removed. Set in Islestone.
 */
const WrittenByAgent = z.object({ id: Id, name: z.string().nullable() }).nullable();

const CustomFieldValue = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]);

const workItemFields = {
    id: Id,
    key: z.string(),
    number: z.number().int(),
    title: z.string(),
    projectId: Id,
    teamId: Id,
    typeId: Id,
    statusId: Id,
    statusCategory: StatusCategory,
    priority: Priority,
    assigneeId: Id.nullable(),
    waitingOnId: Id.nullable(),
    /** The firm the item waits on (8.4h): then `waitingOnId` is null, and naming a person or nobody ends it. Set in Islestone. */
    waitingOnFirm: z.object({ id: Id, name: z.string() }).nullable(),
    parentId: Id.nullable(),
    cycleId: Id.nullable(),
    milestoneId: Id.nullable(),
    labelIds: z.array(Id),
    /** Custom-field values by field id. */
    customFields: z.record(z.string(), CustomFieldValue),
    startDate: DateOnly.nullable(),
    dueDate: DateOnly.nullable(),
    startedAt: Timestamp.nullable(),
    completedAt: Timestamp.nullable(),
    cancelledAt: Timestamp.nullable(),
    createdById: Id,
    version: z.number().int(),
    createdAt: Timestamp,
    updatedAt: Timestamp,
};

/**
 * A work item as a list answers it: no description, and its custom-field values
 * only when the list names one project (`projectId`), as the module's own list.
 */
export const WorkItemSummary = component('WorkItemSummary', z.object({ ...workItemFields, customFields: workItemFields.customFields.optional() }));

/** A work item as its own read answers it, with its description as a document and as plain text. */
export const WorkItem = component(
    'WorkItem',
    z.object({
        ...workItemFields,
        description: ItemTextDocument.nullable(),
        descriptionText: z.string().nullable(),
        writtenByAgent: WrittenByAgent,
    }),
);

export const Relation = component(
    'Relation',
    z.object({
        id: Id,
        type: z.enum(['BLOCKS', 'RELATES', 'DUPLICATES']),
        /** `outgoing`: this item blocks, relates to or duplicates the other; `incoming`: the other way. */
        direction: z.enum(['outgoing', 'incoming']),
        createdAt: Timestamp,
        /** The other item; `hidden` when the key's person may not see it (only its id is sent). */
        workItem: z.object({
            id: Id,
            hidden: z.boolean(),
            key: z.string().optional(),
            title: z.string().optional(),
            statusCategory: StatusCategory.optional(),
        }),
    }),
);

export const Link = component(
    'Link',
    z.object({
        id: Id,
        type: z.enum(['URL', 'PULL_REQUEST', 'COMMIT', 'PAGE']),
        location: z.string(),
        title: z.string().nullable(),
        createdById: Id,
        createdAt: Timestamp,
    }),
);

export const Comment = component(
    'Comment',
    z.object({
        id: Id,
        workItemId: Id,
        authorId: Id,
        writtenByAgent: WrittenByAgent,
        body: ItemTextDocument.nullable(),
        bodyText: z.string(),
        editedAt: Timestamp.nullable(),
        createdAt: Timestamp,
    }),
);

function listOf<T extends z.ZodType>(id: string, item: T) {
    return component(id, z.object({ items: z.array(item) }));
}

function pageOf<T extends z.ZodType>(id: string, item: T) {
    return component(id, z.object({ items: z.array(item), pageInfo: PageInfo }));
}

export const ProjectList = listOf('ProjectList', Project);
export const MilestoneList = listOf('MilestoneList', Milestone);
export const CustomFieldList = listOf('CustomFieldList', CustomField);
export const TeamList = listOf('TeamList', Team);
export const StatusList = listOf('StatusList', Status);
export const WorkItemTypeList = listOf('WorkItemTypeList', WorkItemType);
export const LabelList = listOf('LabelList', Label);
export const CycleList = listOf('CycleList', Cycle);
export const MemberList = listOf('MemberList', Member);
export const RelationList = listOf('RelationList', Relation);
export const LinkList = listOf('LinkList', Link);
export const WorkItemPage = pageOf('WorkItemPage', WorkItemSummary);
export const CommentPage = pageOf('CommentPage', Comment);

// ─── Requests ───────────────────────────────────────────────────────

/** The cursor page's parameters. */
export const PageQuery = z
    .object({
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: z.string().max(1000).optional(),
    })
    .strict();

/** `archived=true` includes archived rows (fields, statuses, types). */
export const ArchivedQuery = z.object({ archived: z.enum(['true', 'false']).optional() }).strict();

/** The projects list: one team's, and archived ones when asked. */
export const ProjectListQuery = z.object({ teamId: z.string().max(64).optional(), archived: z.enum(['true', 'false']).optional() }).strict();

/** The labels list: the workspace's and one team's. */
export const LabelListQuery = z.object({ teamId: z.string().max(64).optional() }).strict();

/** The cycles list: one team's, one status. */
export const CycleListQuery = z
    .object({ teamId: z.string().max(64).optional(), status: z.enum(['upcoming', 'current', 'ended', 'completed']).optional() })
    .strict();

/**
 * The work-item list's filters and orders in their public names (the list's
 * own, `WorkItemQuerySchema`, renamed by the serializer's `toListQuery`).
 * Every filter takes comma-joined ids; `cf.<fieldId>` conditions pass through.
 */
export const WorkItemListQuery = z
    .object({
        projectId: z.string().max(2000).optional(),
        teamId: z.string().max(2000).optional(),
        typeId: z.string().max(2000).optional(),
        statusId: z.string().max(2000).optional(),
        statusCategory: z.string().max(200).optional(),
        priority: z.string().max(200).optional(),
        labelId: z.string().max(2000).optional(),
        parentId: z.string().max(2000).optional(),
        assigneeId: z.string().max(2000).optional(),
        createdById: z.string().max(2000).optional(),
        cycleId: z.string().max(2000).optional(),
        milestoneId: z.string().max(2000).optional(),
        waitingOnId: z.string().max(2000).optional(),
        due: z.enum(DUE_FILTERS).optional(),
        q: z.string().max(200).optional(),
        includeArchived: z.enum(['true', 'false']).optional(),
        order: z.string().max(70).optional(),
        dir: z.enum(['asc', 'desc']).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: z.string().max(1000).optional(),
    })
    .strict();

export type WorkItemListQueryInput = z.infer<typeof WorkItemListQuery>;

// ─── Writes ──────────────────────────────────────────────────

/** A write's answer when the thing is gone: its id and `deleted: true`. */
export const Deleted = component('Deleted', z.object({ id: Id, deleted: z.literal(true) }));

/** A work item's delete: the item and its sub-items, `deletedCount` in all; restored together. */
export const WorkItemDeleted = component('WorkItemDeleted', z.object({ id: Id, deleted: z.literal(true), deletedCount: z.number().int() }));

const WriteId = z.string().min(1).max(64);
const WriteDate = DateOnly.describe('A date, YYYY-MM-DD.');

/**
 * Item text in a request (Islestone's decisions 370 and 372): an item-text
 * document, or a plain string converted by its lines (never Markdown). A
 * string's `<@memberId>` tokens mention people: the key writes as its person.
 * An agent is asked by a person's own hand alone (6.3d): a key's document loses
 * an `agentMention` node, and an agent's token in its string stays text.
 */
function itemTextInput(maxString: number) {
    return z.union([z.string().max(maxString), ItemTextDocument]);
}

const CustomFieldValueInput = z.union([z.null(), z.boolean(), z.number(), z.string().max(2_000), z.array(WriteId).max(200)]);

export const CreateWorkItemRequest = component(
    'CreateWorkItemRequest',
    z
        .object({
            projectId: WriteId,
            typeId: WriteId,
            title: z.string().trim().min(1).max(500),
            description: itemTextInput(100_000).nullish(),
            /** A status of the project's team; its default when absent. */
            statusId: WriteId.optional(),
            priority: Priority.optional(),
            assigneeId: WriteId.nullish(),
            /** The active member the item waits on; refused into a closed status. */
            waitingOnId: WriteId.nullish(),
            /** A work item of the same project, by id. */
            parentId: WriteId.nullish(),
            labelIds: z.array(WriteId).max(50).optional(),
            startDate: WriteDate.nullish(),
            dueDate: WriteDate.nullish(),
            /** A cycle of the project's team that is not completed. */
            cycleId: WriteId.nullish(),
            /** A milestone of the project. */
            milestoneId: WriteId.nullish(),
            /** Custom-field values by field id; `null` leaves a field empty. */
            customFields: z.record(WriteId, CustomFieldValueInput).optional(),
        })
        .strict(),
);

export const UpdateWorkItemRequest = component(
    'UpdateWorkItemRequest',
    z
        .object({
            title: z.string().trim().min(1).max(500).optional(),
            description: itemTextInput(100_000).nullable().optional(),
            priority: Priority.optional(),
            typeId: WriteId.optional(),
            startDate: WriteDate.nullable().optional(),
            dueDate: WriteDate.nullable().optional(),
            /** Another status of the item's team. Sent alone: a status change is its own write. */
            statusId: WriteId.optional(),
        })
        .strict(),
);

export const SetAssigneeRequest = component('SetAssigneeRequest', z.object({ assigneeId: WriteId.nullable() }).strict());
export const SetWaitingOnRequest = component('SetWaitingOnRequest', z.object({ waitingOnId: WriteId.nullable() }).strict());
export const SetCycleRequest = component('SetCycleRequest', z.object({ cycleId: WriteId.nullable() }).strict());
export const SetMilestoneRequest = component('SetMilestoneRequest', z.object({ milestoneId: WriteId.nullable() }).strict());
/** The item's labels after the write, all of them: the set is replaced. */
export const SetLabelsRequest = component('SetLabelsRequest', z.object({ labelIds: z.array(WriteId).max(50) }).strict());
/** The field's value; `null` clears it. Parsed against the field's type. */
export const SetCustomFieldValueRequest = component('SetCustomFieldValueRequest', z.object({ value: CustomFieldValueInput }).strict());

export const CreateRelationRequest = component(
    'CreateRelationRequest',
    z
        .object({
            /** `BLOCKS`: this item blocks the other; `DUPLICATES`: this item duplicates the other (and is cancelled). */
            type: z.enum(['BLOCKS', 'RELATES', 'DUPLICATES']),
            /** The other work item, by id or key. */
            workItemId: WriteId,
        })
        .strict(),
);

export const CreateLinkRequest = component(
    'CreateLinkRequest',
    z
        .object({
            type: z.enum(['URL', 'PULL_REQUEST', 'COMMIT']),
            /** An http or https URL. */
            location: z.string().trim().min(1).max(2_000),
            title: z.string().max(500).nullish(),
        })
        .strict(),
);

export const CommentRequest = component('CommentRequest', z.object({ body: itemTextInput(20_000) }).strict());
