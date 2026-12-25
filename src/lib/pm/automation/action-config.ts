/**
 * What a rule's action is told to do (Islestone modules A35b, A35c, A36b and
 * 6.3d; Islestone's `lib/automation/action-config.ts`, sub-phases 5.1a, 5.1b and
 * 5.1d, same licensor): one schema per action and `parseActionConfig`. Client-safe, so
 * a builder reads a stored configuration with the server's own parser.
 */
import { z } from 'zod';

import { REVIEW_LIMITS } from '@/app-layer/domain/pm/review-limits';

const Id = z.string().trim().min(1).max(64);
const DateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A date is YYYY-MM-DD.');

export const WORK_ITEM_PRIORITIES = ['NONE', 'URGENT', 'HIGH', 'MEDIUM', 'LOW'] as const;

/** A notice's words, a comment's body and a new item's title may name the item's key, title and state (its decision 624). */
export const AUTOMATION_PLACEHOLDERS = ['{key}', '{title}', '{state}'] as const;

/** A notice's words (its decision 624). */
export const NOTICE_WORDS_MAX = 280;
export const COMMENT_BODY_MAX = 2_000;
export const CREATED_TITLE_MAX = 200;

/** The people of the event's own item a notice may go to, read when it is sent (its decisions 79 and 624). */
export const NOTIFY_ROLES = ['ASSIGNEE', 'WAITING_ON', 'WATCHERS', 'CREATOR'] as const;
export type NotifyRole = (typeof NOTIFY_ROLES)[number];

/** A notice is also posted to at most this many Slack channels (its decision 710). */
export const NOTIFY_CHAT_CHANNELS_MAX = 5;

/** The rule's own words, to people, recipient lists and the item's people, and to Slack channels (A38e). */
export const NotifyConfig = z
    .object({
        words: z.string().trim().min(1).max(NOTICE_WORDS_MAX),
        userIds: z.array(Id).max(50).default([]),
        recipientListIds: z.array(Id).max(10).default([]),
        roles: z.array(z.enum(NOTIFY_ROLES)).max(NOTIFY_ROLES.length).default([]),
        chatChannelIds: z.array(Id).max(NOTIFY_CHAT_CHANNELS_MAX).default([]),
    })
    .strict()
    .refine((c) => new Set(c.chatChannelIds).size === c.chatChannelIds.length, 'A chat channel is named once.')
    .refine((c) => c.userIds.length + c.recipientListIds.length + c.roles.length + c.chatChannelIds.length > 0, 'A notice names at least one recipient or chat channel.');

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

export const REVIEW_STEP_MODES = ['ALL', 'ANY'] as const;

/** One step added after those the item's review has (its decision 627), as a person's editor would send it. */
export const AddReviewStepConfig = z
    .object({
        name: z.string().trim().min(1).max(REVIEW_LIMITS.stepNameMax),
        mode: z.enum(REVIEW_STEP_MODES),
        dueInWorkingDays: z.number().int().min(REVIEW_LIMITS.minDueInWorkingDays).max(REVIEW_LIMITS.maxDueInWorkingDays),
        memberIds: z.array(Id).max(REVIEW_LIMITS.maxMembersPerStep).default([]),
        recipientListIds: z.array(Id).max(REVIEW_LIMITS.maxListsPerStep).default([]),
    })
    .strict()
    .refine((c) => c.memberIds.length + c.recipientListIds.length > 0, 'A review step names at least one member or recipient list.');

/** One configured webhook, by id: never an address, so a rule reaches only where those who manage webhooks allow (its decision 659). */
export const WebhookConfig = z.object({ webhookId: Id }).strict();

/** What a rule asks an agent to do. Within what one run of an agent takes (`DELEGATE_LIMITS.runPrompt`), so a rule that was saved never asks too much. */
export const AGENT_TEXT_MAX = 2_000;

/**
 * One agent, and what it is asked to do (6.3d). The text is said to the agent as
 * it is written: it takes no placeholder, because an item's title is other
 * people's words and would reach the agent as its task.
 */
export const HandToAgentConfig = z.object({ agentId: Id, text: z.string().trim().min(1).max(AGENT_TEXT_MAX) }).strict();

export type NotifyActionConfig = z.infer<typeof NotifyConfig>;
export type CreateWorkItemActionConfig = z.infer<typeof CreateWorkItemConfig>;
export type SetFieldActionConfig = z.infer<typeof SetFieldConfig>;
export type AssignActionConfig = z.infer<typeof AssignConfig>;
export type AddCommentActionConfig = z.infer<typeof AddCommentConfig>;
export type AddReviewStepActionConfig = z.infer<typeof AddReviewStepConfig>;
export type WebhookActionConfig = z.infer<typeof WebhookConfig>;
export type HandToAgentActionConfig = z.infer<typeof HandToAgentConfig>;

export type AutomationActionConfig =
    | { actionType: 'NOTIFY'; config: NotifyActionConfig }
    | { actionType: 'CREATE_WORK_ITEM'; config: CreateWorkItemActionConfig }
    | { actionType: 'SET_FIELD'; config: SetFieldActionConfig }
    | { actionType: 'ASSIGN'; config: AssignActionConfig }
    | { actionType: 'ADD_COMMENT'; config: AddCommentActionConfig }
    | { actionType: 'ADD_REVIEW_STEP'; config: AddReviewStepActionConfig }
    | { actionType: 'WEBHOOK'; config: WebhookActionConfig }
    | { actionType: 'HAND_TO_AGENT'; config: HandToAgentActionConfig };

export type AutomationActionTypeName = AutomationActionConfig['actionType'];

/** The actions a rule may name, in the order a builder offers them. */
export const AUTOMATION_ACTION_TYPES = ['NOTIFY', 'CREATE_WORK_ITEM', 'SET_FIELD', 'ASSIGN', 'ADD_COMMENT', 'ADD_REVIEW_STEP', 'WEBHOOK', 'HAND_TO_AGENT'] as const satisfies readonly AutomationActionTypeName[];

/** Which actions act on the event's own item, so an event about none cannot run them. */
export const ITEM_ACTION_TYPES: ReadonlySet<AutomationActionTypeName> = new Set(['SET_FIELD', 'ASSIGN', 'ADD_COMMENT', 'ADD_REVIEW_STEP', 'HAND_TO_AGENT']);

/** Parse a configuration against its action; `null` when it does not parse. */
export function parseActionConfig(actionType: string, raw: unknown): AutomationActionConfig | null {
    switch (actionType) {
        case 'NOTIFY': {
            const r = NotifyConfig.safeParse(raw);
            return r.success ? { actionType, config: r.data } : null;
        }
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
        case 'ADD_REVIEW_STEP': {
            const r = AddReviewStepConfig.safeParse(raw);
            return r.success ? { actionType, config: r.data } : null;
        }
        case 'WEBHOOK': {
            const r = WebhookConfig.safeParse(raw);
            return r.success ? { actionType, config: r.data } : null;
        }
        case 'HAND_TO_AGENT': {
            const r = HandToAgentConfig.safeParse(raw);
            return r.success ? { actionType, config: r.data } : null;
        }
        default:
            return null;
    }
}
