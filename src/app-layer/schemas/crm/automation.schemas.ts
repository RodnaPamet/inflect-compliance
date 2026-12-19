/**
 * Request shapes of CRM's automation rules (Inflect Business P11.3a). Every
 * body is strict: a member the route does not take is a 400, never ignored,
 * so a body cannot name a rule's trigger, action, module, author, status
 * history or workspace. The usecase checks every number's bounds and says
 * which is out of range.
 */
import { z } from 'zod';
import { CRM_AUTOMATION_RULE_STATUSES } from '@/lib/crm/automation-rules';

const booleanParam = z.enum(['true', 'false']).transform((v) => v === 'true');

/** The configuration a manager states; a missing member keeps the current value (or the default). */
const ruleConfig = {
    idleDays: z.number().int().optional(),
    cooldownDays: z.number().int().optional(),
    dailyLimit: z.number().int().optional(),
    pipelineId: z.string().min(1).max(64).nullable().optional(),
    taskTitle: z.string().max(1000).optional(),
    taskDueInDays: z.number().int().optional(),
};

export const CrmAutomationRuleListQuery = z
    .object({
        includeArchived: booleanParam.optional(),
    })
    .strict();

/** Make a rule: paused unless `enabled` is true. */
export const CrmAutomationRuleCreateBody = z
    .object({
        ...ruleConfig,
        label: z.string().max(400),
        taskTitle: z.string().max(1000),
        enabled: z.boolean().optional(),
    })
    .strict();

/** Change a rule's configuration or label, naming the revision read. */
export const CrmAutomationRuleReviseBody = z
    .object({
        ...ruleConfig,
        expectedRevision: z.number().int().min(1),
        label: z.string().max(400).optional(),
    })
    .strict();

/** Pause, resume or archive a rule; archived is final. */
export const CrmAutomationRuleStatusBody = z
    .object({
        status: z.enum(CRM_AUTOMATION_RULE_STATUSES),
    })
    .strict();

/** What a rule would do now: a new configuration, or a rule's with changes laid over it. */
export const CrmAutomationRulePreviewBody = z
    .object({
        ruleId: z.string().min(1).max(64).nullable().optional(),
        config: z.object(ruleConfig).strict().optional(),
    })
    .strict();
