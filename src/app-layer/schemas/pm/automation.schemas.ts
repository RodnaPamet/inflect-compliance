/**
 * The automation routes' request shapes (Islestone modules A35d and A36a; Islestone's
 * `schemas/automation.schemas.ts`, sub-phases 5.1a, 5.1b and 5.1d, same licensor).
 * Bounds only: the usecase says which trigger, filter field, action and
 * following rule a rule may name.
 */
import { z } from 'zod';

import { AUTOMATION_ACTION_TYPES } from '@/lib/pm/automation/action-config';
import { FILTER_OPERATORS, type FilterGroup } from '@/lib/pm/automation/filters';
import { ScheduleConfigSchema } from '@/lib/pm/automation/schedule';
import { AUTOMATION_EXECUTION_STATUSES, SAVABLE_RULE_STATUSES } from '@/lib/pm/automation/types';
import { SavedViewFiltersSchema } from '@/lib/pm/work-items/saved-view';

const Id = z.string().trim().min(1).max(64);

const FilterConditionSchema = z
    .object({
        field: z.string().trim().min(1).max(64),
        operator: z.enum(FILTER_OPERATORS),
        value: z.union([z.string().max(200), z.number(), z.boolean(), z.array(z.string().max(200)).max(100)]),
    })
    .strict();

const filterGroup = <T extends z.ZodTypeAny>(condition: T) => z.object({ logic: z.enum(['AND', 'OR']), conditions: z.array(condition).max(50) }).strict();

/** At most three levels, 50 conditions each. */
export const TriggerFilterSchema = filterGroup(
    z.union([FilterConditionSchema, filterGroup(z.union([FilterConditionSchema, filterGroup(FilterConditionSchema)]))]),
) as z.ZodType<FilterGroup>;

/** What a create and a change share; a change names what it changes. */
const ruleFields = {
    description: z.string().trim().max(1000).nullable().optional(),
    triggerFilter: TriggerFilterSchema.nullable().optional(),
    /** Over the item as it is, in the list's own filter grammar (its decision 619). */
    conditions: SavedViewFiltersSchema.nullable().optional(),
    /** When a trigger on a date or a recurring one fires; no other trigger takes one. */
    scheduleConfig: ScheduleConfigSchema.nullable().optional(),
    nextRuleId: Id.nullable().optional(),
    elseRuleId: Id.nullable().optional(),
    nextRuleDelayMinutes: z.number().int().min(0).max(10_080).optional(),
    timeoutMinutes: z.number().int().min(1).max(1440).nullable().optional(),
    priority: z.number().int().min(-1000).max(1000).optional(),
    status: z.enum(SAVABLE_RULE_STATUSES).optional(),
};
const RuleName = z.string().trim().min(1).max(120);
const TriggerEvent = z.string().trim().min(1).max(64);

export const CreateAutomationRuleSchema = z
    .object({
        name: RuleName,
        /** `null` or absent: the workspace's rule. Fixed once made. */
        projectId: Id.nullable().optional(),
        triggerEvent: TriggerEvent,
        actionType: z.enum(AUTOMATION_ACTION_TYPES),
        actionConfig: z.unknown(),
        ...ruleFields,
    })
    .strict();
export type CreateAutomationRuleInput = z.infer<typeof CreateAutomationRuleSchema>;

export const UpdateAutomationRuleSchema = z
    .object({
        name: RuleName.optional(),
        triggerEvent: TriggerEvent.optional(),
        actionType: z.enum(AUTOMATION_ACTION_TYPES).optional(),
        actionConfig: z.unknown().optional(),
        ...ruleFields,
    })
    .strict()
    .refine((u) => Object.keys(u).length > 0, 'Name at least one change.');
export type UpdateAutomationRuleInput = z.infer<typeof UpdateAutomationRuleSchema>;

export const AutomationRuleListQuerySchema = z
    .object({
        status: z.enum(['DRAFT', 'ENABLED', 'DISABLED', 'ARCHIVED']).optional(),
        projectId: Id.optional(),
        triggerEvent: z.string().max(64).optional(),
        held: z.enum(['true', 'false']).optional(),
    })
    .strict();
export type AutomationRuleListQuery = z.infer<typeof AutomationRuleListQuerySchema>;

export const AutomationExecutionListQuerySchema = z
    .object({
        ruleId: Id.optional(),
        status: z.enum(AUTOMATION_EXECUTION_STATUSES).optional(),
        rootExecutionId: Id.optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: z.string().min(1).max(1000).optional(),
    })
    .strict();
export type AutomationExecutionListQuery = z.infer<typeof AutomationExecutionListQuerySchema>;

/** A person's one change to an execution. */
export const CancelAutomationExecutionSchema = z.object({ status: z.literal('CANCELLED') }).strict();

/** "Run again" names an earlier execution of the rule, "Run now" a work item: exactly one. */
export const RetriggerAutomationRuleSchema = z.union([z.object({ executionId: Id }).strict(), z.object({ workItemId: Id }).strict()]);
export type RetriggerAutomationRuleInput = z.infer<typeof RetriggerAutomationRuleSchema>;

/** "Test": over an item, an earlier execution's event, or the rule's newest one. */
export const DryRunAutomationRuleSchema = z
    .object({ workItemId: Id.optional(), executionId: Id.optional() })
    .strict()
    .refine((v) => !(v.workItemId && v.executionId), { message: 'Name an item or an execution, not both.' });
export type DryRunAutomationRuleInput = z.infer<typeof DryRunAutomationRuleSchema>;

/** The usecase holds each limit to the module's own most. */
export const AutomationSettingsSchema = z.object({ workspaceHourlyLimit: z.number().int().min(1).max(5_000), ruleHourlyLimit: z.number().int().min(1).max(500) }).strict();
export type AutomationSettingsInput = z.infer<typeof AutomationSettingsSchema>;

export const AutomationAnalyticsQuerySchema = z.object({ days: z.enum(['7', '30', '90']).default('30') }).strict();
