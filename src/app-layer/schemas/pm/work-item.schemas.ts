/**
 * Request schemas for the PM module's work items (Islestone module A2;
 * Islestone's `src/lib/schemas/work-item.ts`, same licensor; custom fields,
 * cycles, milestones, waiting on, templates and estimates came with their
 * areas; goals arrive with theirs). Every body is strict.
 */
import { z } from 'zod';

import { DUE_FILTERS } from '@/app-layer/domain/pm/work-item-due';
import { badRequest } from '@/lib/errors/types';
import { DELEGATE_LIMITS } from '@/lib/pm/delegate/types';
import { COMMENT_UPLOADS_MAX } from '@/lib/pm/files/attachments';
import { CUSTOM_FIELD_FILTER_PREFIX, fieldIdOfFilterKey } from '@/lib/pm/work-items/custom-fields';
import { ESTIMATE_LIMITS, ESTIMATE_UNITS } from '@/lib/pm/work-items/estimate';
import { isListOrder, QUESTION_ORDER } from '@/lib/pm/work-items/list-sorts';
import { RESCHEDULE_MAX } from '@/lib/pm/work-items/reschedule';
import { CustomFieldValuesInputSchema } from './custom-field.schemas';
import { DateOnly } from './date-only.schemas';
import { PositionSchema } from './work-config.schemas';

export { DateOnly, PositionSchema };

export const WORK_ITEM_PRIORITIES = ['NONE', 'URGENT', 'HIGH', 'MEDIUM', 'LOW'] as const;

const Id = z.string().min(1).max(64);
const Title = z.string().trim().min(1).max(500);

/** Item text: a plain string (converted by its lines) or an item-text document, validated by the usecase. */
export function itemTextInputSchema(maxString: number) {
    return z.union([z.string().max(maxString), z.record(z.string(), z.unknown())]);
}
const Description = itemTextInputSchema(100_000);

/** Whole points, 0 to 100 (A19a; `ESTIMATE_LIMITS`). */
export const EstimatePointsSchema = z.number().int().min(0).max(ESTIMATE_LIMITS.pointsMax);
/** Whole minutes, 0 to 60,000 (A19a; `ESTIMATE_LIMITS`). */
export const EstimateMinutesSchema = z.number().int().min(0).max(ESTIMATE_LIMITS.minutesMax);

/**
 * `PUT /pm/work-items/:id/estimate` (A19a; Islestone's decision 257): the
 * value in the item's team's current unit (points, or minutes for hours),
 * `null` to clear it. `unit` names the unit the value was typed in; another
 * than the team's is 400 `ESTIMATE_UNIT`.
 */
export const SetWorkItemEstimateSchema = z
    .object({ value: z.number().int().min(0).max(ESTIMATE_LIMITS.minutesMax).nullable(), unit: z.enum(ESTIMATE_UNITS).optional() })
    .strict();

export const CreateWorkItemSchema = z
    .object({
        projectId: Id,
        /** Required unless `templateId` names a template that gives one (A7c1). */
        typeId: Id.optional(),
        /** Required unless `templateId` names a template (A7c1). */
        title: Title.optional(),
        description: Description.nullish(),
        stateId: Id.optional(),
        priority: z.enum(WORK_ITEM_PRIORITIES).optional(),
        assigneeId: Id.nullish(),
        parentId: Id.nullish(),
        labelIds: z.array(Id).max(50).optional(),
        /** A cycle of the project's team that takes items (A6c). */
        cycleId: Id.nullish(),
        /** A milestone of the item's project (A7a). */
        milestoneId: Id.nullish(),
        /** A live, unarchived goal (A16b); naming one also asks `pm_goals.view`. */
        goalId: Id.nullish(),
        /** The active member the item waits on (A10a), or a firm in their place (8.4h); refused into a closed state. */
        waitingOnUserId: Id.nullish(),
        waitingOnFirmId: Id.nullish(),
        /**
         * The estimate (A19a) in the column of the project's team's unit: the
         * other column is 400 `ESTIMATE_UNIT`, any value on a team that does
         * not estimate 409 `ESTIMATES_OFF`.
         */
        estimatePoints: EstimatePointsSchema.nullish(),
        estimateMinutes: EstimateMinutesSchema.nullish(),
        startDate: DateOnly.nullish(),
        dueDate: DateOnly.nullish(),
        /** Values of the project's live fields, keyed by field id (A7c1). */
        customFields: CustomFieldValuesInputSchema.optional(),
        /** An item template of the project (A7c1): the request wins for every field it names. */
        templateId: Id.optional(),
        position: PositionSchema.optional(),
    })
    .strict()
    .refine((b) => b.templateId !== undefined || (b.typeId !== undefined && b.title !== undefined), 'Give a title and a type, or a template.');

export const UpdateWorkItemSchema = z
    .object({
        title: Title.optional(),
        description: Description.nullable().optional(),
        priority: z.enum(WORK_ITEM_PRIORITIES).optional(),
        typeId: Id.optional(),
        startDate: DateOnly.nullable().optional(),
        dueDate: DateOnly.nullable().optional(),
    })
    .strict();

export const SetWorkItemStateSchema = z.object({ stateId: Id }).strict();
export const AssignWorkItemSchema = z.object({ assigneeId: Id.nullable() }).strict();
/** Hand the item to an agent, with what is asked of it (6.3a). */
export const DelegateWorkItemSchema = z.object({ agentId: Id, text: z.string().max(DELEGATE_LIMITS.entryText).nullish() }).strict();
/** A person's word to the agent at work on the item. */
export const PromptDelegateSchema = z.object({ text: z.string().min(1).max(DELEGATE_LIMITS.entryText) }).strict();
/** The person an open item waits on, or nobody (A10a). */
export const SetWorkItemWaitingOnSchema = z.union([z.object({ userId: Id.nullable() }).strict(), z.object({ firmId: Id }).strict()]);
/** Mark a comment of the item as its answer (A10c). `stateId` chooses the Done state an open item moves to. */
export const MarkWorkItemAnswerSchema = z.object({ commentId: Id, stateId: Id.nullish() }).strict();

/** The list's query: the 2.2 filters and the sorts (A5b); `cf.<fieldId>` conditions are read apart (`splitListQuery`). */
export const WorkItemQuerySchema = z
    .object({
        projectId: z.string().max(2000).optional(),
        teamId: z.string().max(2000).optional(),
        typeId: z.string().max(2000).optional(),
        stateId: z.string().max(2000).optional(),
        stateCategory: z.string().max(200).optional(),
        priority: z.string().max(200).optional(),
        labelId: z.string().max(2000).optional(),
        parentId: z.string().max(2000).optional(),
        assigneeId: z.string().max(2000).optional(),
        /** Cycle ids, `none` and `current` (the cycles current today), comma-joined (A6c). */
        cycleId: z.string().max(2000).optional(),
        /** Milestone ids and `none`, comma-joined (A7a). */
        milestoneId: z.string().max(2000).optional(),
        /** Goal ids, comma-joined (A16b): items of the projects under those goals or their sub-goals, or naming one of them. Asks `pm_goals.view`. */
        goalId: z.string().max(2000).optional(),
        /** Initiative ids, comma-joined (A16b): items of their projects. Asks `pm_goals.view`. */
        initiativeId: z.string().max(2000).optional(),
        /** Whom the item waits on, comma-joined (A10a): user ids, `firm:<id>` (8.4h), `none` (nobody) and `me` (the caller, A12a). */
        waitingOnId: z.string().max(2000).optional(),
        /** User ids and `me` (the caller), comma-joined (A13d): items whose open review step still asks them. */
        reviewerId: z.string().max(2000).optional(),
        /** Ids of the agents items are handed to, `any` (some agent) and `none` (no agent), comma-joined (6.3b). */
        delegate: z.string().max(2000).optional(),
        /** Only `me`: items whose agent waits for an answer from the caller, the item's assignee or whoever handed it over (6.3b). */
        agentAsks: z.enum(['me']).optional(),
        createdById: z.string().max(2000).optional(),
        /** Only `me`: the caller's watched items, resolved from the request context. */
        watching: z.enum(['me']).optional(),
        due: z.enum(DUE_FILTERS).optional(),
        q: z.string().max(200).optional(),
        /** Item ids (comma-joined, at most 100): which of these the list holds. */
        ids: z.string().max(7000).optional(),
        includeArchived: z.enum(['true', 'false', '1', '0']).optional(),
        /** A named sort or `cf:<fieldId>` (A5b), or `asked` with `agentAsks` (6.3b); checked again by the usecase. */
        order: z
            .string()
            .max(70)
            .refine((o) => isListOrder(o) || o === QUESTION_ORDER, 'Unknown order.')
            .optional(),
        dir: z.enum(['asc', 'desc']).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: z.string().max(1000).optional(),
    })
    .strict()
    .transform(({ includeArchived, ...q }) => ({ ...q, includeArchived: includeArchived === 'true' || includeArchived === '1' }));

/**
 * The list query's parts (A5b): its `cf.<fieldId>` parameters, keyed by
 * field id (the value, `<op>[:<operand>]`, is parsed against the field's
 * type by the usecase), and every other parameter for `WorkItemQuerySchema`,
 * which stays strict.
 */
export function splitListQuery(params: URLSearchParams): { rest: Record<string, string>; customFields: Record<string, string> } {
    const rest: Record<string, string> = {};
    const customFields: Record<string, string> = {};
    for (const [key, value] of params) {
        if (!key.startsWith(CUSTOM_FIELD_FILTER_PREFIX)) {
            rest[key] = value;
            continue;
        }
        const fieldId = fieldIdOfFilterKey(key);
        if (!fieldId || value.length > 2_000) throw badRequest(`Invalid field filter ${key}.`, { reason: 'FIELD_FILTER_INVALID' });
        customFields[fieldId] = value;
    }
    return { rest, customFields };
}

/** The calendar view's window (A17): two dates, both inclusive; the usecase bounds its length. */
export const CalendarWindowSchema = z.object({ from: DateOnly, to: DateOnly }).strict();

export const PageQuerySchema = z
    .object({
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: z.string().max(1000).optional(),
    })
    .strict();

// ── A2b, second half: moves, relations, labels on an item, bulk acts ──

export const WORK_ITEM_RELATION_TYPES = ['BLOCKS', 'RELATES', 'DUPLICATES'] as const;
export const WORKFLOW_STATE_CATEGORY_VALUES = ['BACKLOG', 'UNSTARTED', 'STARTED', 'DONE', 'CANCELLED'] as const;

/**
 * The move route takes exactly one of `position` (reorder), `parentId`
 * (re-parent, `null` for the top level) or `projectId` (another project). A
 * board drop sends `stateId`, optionally with a `position` among the
 * destination column's neighbours: the state change and the reorder are one
 * transaction.
 */
export const MoveWorkItemSchema = z
    .object({
        position: PositionSchema.optional(),
        parentId: Id.nullable().optional(),
        projectId: Id.optional(),
        /** With `projectId`: the mover was told that the move changes who sees the item (409 `MOVE_CHANGES_WHO_SEES`), and wants it (8.4d). */
        confirmWhoSees: z.boolean().optional(),
        stateId: Id.optional(),
    })
    .strict()
    .refine((b) => b.confirmWhoSees === undefined || b.projectId !== undefined, 'confirmWhoSees goes with projectId.')
    .refine((b) => {
        const modes = (b.projectId !== undefined ? 1 : 0) + (b.parentId !== undefined ? 1 : 0) + (b.stateId !== undefined ? 1 : 0);
        return modes === 1 || (modes === 0 && b.position !== undefined);
    }, 'Give one of position, parentId, projectId or stateId.');

export const AddWorkItemRelationSchema = z.object({ type: z.enum(WORK_ITEM_RELATION_TYPES), toId: Id }).strict();

export const AddWorkItemLabelsSchema = z.object({ labelIds: z.array(Id).min(1).max(50) }).strict();
export const SetWorkItemLabelsSchema = z.object({ labelIds: z.array(Id).max(50) }).strict();

/** At most 100 items in one bulk act (the usecase's `BULK_MAX`). */
const BulkIds = z.array(Id).min(1).max(100);

export const BulkWorkItemDeleteSchema = z.object({ workItemIds: BulkIds }).strict();
export const BulkWorkItemAssignSchema = z.object({ workItemIds: BulkIds, assigneeId: Id.nullable() }).strict();
export const BulkWorkItemStateSchema = z
    .object({ workItemIds: BulkIds, stateId: Id.optional(), stateCategory: z.enum(WORKFLOW_STATE_CATEGORY_VALUES).optional() })
    .strict()
    .refine((b) => !b.stateId !== !b.stateCategory, 'Give either stateId or stateCategory.');
export const BulkWorkItemDueDateSchema = z.object({ workItemIds: BulkIds, dueDate: DateOnly.nullable() }).strict();

/**
 * One item's new dates in a change from the timeline (A15; Islestone's
 * decision 194): the version the browser read (checked against the locked
 * row) and both dates as they are to be stored.
 */
const RescheduleDates = z.object({ id: Id, version: z.number().int().min(1), startDate: DateOnly.nullable(), dueDate: DateOnly.nullable() }).strict();

/**
 * `POST /pm/work-items/bulk/dates`: the dragged item and the items it pushes
 * later, at most 100 in all, all or nothing.
 */
export const RescheduleWorkItemsSchema = z
    .object({ dragged: RescheduleDates, pushed: z.array(RescheduleDates).max(RESCHEDULE_MAX - 1) })
    .strict()
    .refine((b) => new Set([b.dragged.id, ...b.pushed.map((p) => p.id)]).size === b.pushed.length + 1, 'Each work item appears once.');

// ── A2c: comments, watchers and links ──

/** `uploadIds` (A31b): the files the author sent while writing, taken by the comment all or none. */
export const AddCommentSchema = z.object({ body: itemTextInputSchema(20_000), uploadIds: z.array(Id).max(COMMENT_UPLOADS_MAX).optional() }).strict();
export const EditCommentSchema = z.object({ body: itemTextInputSchema(20_000) }).strict();

/** `PAGE`: `location` is a page's id (A26a). */
export const WORK_ITEM_LINK_TYPE_VALUES = ['URL', 'PULL_REQUEST', 'COMMIT', 'PAGE'] as const;
export const AddWorkItemLinkSchema = z
    .object({
        type: z.enum(WORK_ITEM_LINK_TYPE_VALUES),
        location: z.string().trim().min(1).max(2_000),
        title: z.string().max(500).nullish(),
    })
    .strict();
