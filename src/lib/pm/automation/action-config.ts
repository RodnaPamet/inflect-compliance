/**
 * What a rule's action is told to do (Islestone module A35b; Islestone's
 * `lib/automation/action-config.ts`, sub-phases 5.1a and 5.1b, same licensor):
 * one schema per action and `parseActionConfig`. Client-safe, so a builder
 * reads a stored configuration with the server's own parser.
 *
 * Here are the actions that change work items. "Notify" comes with the
 * notices (A35c), "Add review step" and "Call webhook" with A36 and A37: until
 * then their configurations do not parse, and a rule naming one stops with
 * `CONFIG_INVALID`.
 */
import { z } from 'zod';

const Id = z.string().trim().min(1).max(64);
const DateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A date is YYYY-MM-DD.');

export const WORK_ITEM_PRIORITIES = ['NONE', 'URGENT', 'HIGH', 'MEDIUM', 'LOW'] as const;

/** A comment's body and a new item's title may name the item's key, title and state (its decision 624). */
export const AUTOMATION_PLACEHOLDERS = ['{key}', '{title}', '{state}'] as const;

export const COMMENT_BODY_MAX = 2_000;
export const CREATED_TITLE_MAX = 200;

export const CreateWorkItemConfig = z
    .object({
        projectId: Id,
        templateId: Id.optional(),
        typeId: Id.optional(),
        /** Plain text; the placeholders name the event's item. */
        title: z.string().trim().min(1).max(CREATED_TITLE_MAX).optional(),
        stateId: Id.optional(),
        priority: z.enum(WORK_ITEM_PRIORITIES).optional(),
        assigneeId: Id.nullable().optional(),
        labelIds: z.array(Id).max(20).optional(),
        /** The new item's due date, so many days after the event's day. */
        dueInDays: z.number().int().min(0).max(3650).optional(),
        /** Make the new item a sub-item of the event's item (same project only). */
        asSubItem: z.boolean().optional(),
    })
    .strict()
    .refine((c) => c.templateId !== undefined || (c.typeId !== undefined && c.title !== undefined), 'Name an item template, or a type and a title.');

const DateTarget = z
    .object({
        /** A date, or `null` to clear. */
        date: DateOnly.nullable().optional(),
        /** Days after the event's day (negative: before). */
        offsetDays: z.number().int().min(-3650).max(3650).optional(),
    })
    .strict()
    .refine((d) => (d.date !== undefined) !== (d.offsetDays !== undefined), 'Name a date or an offset, not both.');

/**
 * What "Set field" may change. Never the estimate (a person's judgement,
 * Islestone's ADR 0012) or the answer (a person's act, its decision 114).
 */
export const SetFieldConfig = z.discriminatedUnion('field', [
    z.object({ field: z.literal('state'), stateId: Id }).strict(),
    z.object({ field: z.literal('priority'), priority: z.enum(WORK_ITEM_PRIORITIES) }).strict(),
    z.object({ field: z.literal('startDate'), value: DateTarget }).strict(),
    z.object({ field: z.literal('dueDate'), value: DateTarget }).strict(),
    z.object({ field: z.literal('labels'), add: z.array(Id).max(20).default([]), remove: z.array(Id).max(20).default([]) }).strict(),
    z.object({ field: z.literal('cycle'), cycleId: Id.nullable() }).strict(),
    z.object({ field: z.literal('milestone'), milestoneId: Id.nullable() }).strict(),
    z.object({ field: z.literal('goal'), goalId: Id.nullable() }).strict(),
    z.object({ field: z.literal('waitingOn'), userId: Id.nullable() }).strict(),
    z.object({ field: z.literal('customField'), fieldId: Id, value: z.unknown() }).strict(),
]);

export const AssignConfig = z
    .object({
        assignee: z.discriminatedUnion('kind', [
            z.object({ kind: z.literal('member'), userId: Id }).strict(),
            z.object({ kind: z.literal('creator') }).strict(),
            z.object({ kind: z.literal('nobody') }).strict(),
        ]),
    })
    .strict();

/** Plain text, put through the comment's own door, which records no mention for a rule. */
export const AddCommentConfig = z.object({ body: z.string().trim().min(1).max(COMMENT_BODY_MAX) }).strict();

export type CreateWorkItemActionConfig = z.infer<typeof CreateWorkItemConfig>;
export type SetFieldActionConfig = z.infer<typeof SetFieldConfig>;
export type AssignActionConfig = z.infer<typeof AssignConfig>;
export type AddCommentActionConfig = z.infer<typeof AddCommentConfig>;

export type AutomationActionConfig =
    | { actionType: 'CREATE_WORK_ITEM'; config: CreateWorkItemActionConfig }
    | { actionType: 'SET_FIELD'; config: SetFieldActionConfig }
    | { actionType: 'ASSIGN'; config: AssignActionConfig }
    | { actionType: 'ADD_COMMENT'; config: AddCommentActionConfig };

export type AutomationActionTypeName = AutomationActionConfig['actionType'];

/** Parse a configuration against its action; `null` when it does not parse. */
export function parseActionConfig(actionType: string, raw: unknown): AutomationActionConfig | null {
    switch (actionType) {
        case 'CREATE_WORK_ITEM': {
            const r = CreateWorkItemConfig.safeParse(raw);
            return r.success ? { actionType, config: r.data } : null;
        }
        case 'SET_FIELD': {
            const r = SetFieldConfig.safeParse(raw);
            return r.success ? { actionType, config: r.data } : null;
        }
        case 'ASSIGN': {
            const r = AssignConfig.safeParse(raw);
            return r.success ? { actionType, config: r.data } : null;
        }
        case 'ADD_COMMENT': {
            const r = AddCommentConfig.safeParse(raw);
            return r.success ? { actionType, config: r.data } : null;
        }
        default:
            return null;
    }
}
