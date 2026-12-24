/**
 * Zod schemas for automation-rule API input (Workflow Automation Epic 1).
 *
 * The action config is a discriminated union keyed on `actionType`, mirroring
 * `AutomationActionConfig` in `src/app-layer/automation/types.ts`. The trigger
 * filter stays a permissive record at Epic 1 (flat equality map); Epic 4
 * replaces it with the recursive FilterGroup DSL.
 */
import { z } from 'zod';
import { AutomationActionType, AutomationRuleStatus } from '@prisma/client';
import { moduleOfAutomationEvent } from '@/app-layer/automation/events';
import { inAppOrWebHref } from '@/lib/security/safe-url';

const Name = z.string().min(1, 'Name is required').max(200).transform((s) => s.trim());

/**
 * A trigger event of the generic rule builder. A module's own event (P11.3a,
 * `MODULE_AUTOMATION_EVENTS`) is refused: only that module's rules subscribe
 * to it, written by the module's own usecases.
 */
const TriggerEvent = z
    .string()
    .min(1, 'Trigger event is required')
    .refine((event) => moduleOfAutomationEvent(event) === null, {
        message: "MODULE_EVENT_OWN_RULES: this event is a module's own; only that module's rules subscribe to it",
    });
const OptionalDescription = z
    .union([z.string().max(2000).transform((s) => s.trim()), z.null()])
    .optional();

// ─── Action config (discriminated union) ────────────────────────────

const NotifyUserConfig = z.object({
    userIds: z.array(z.string().min(1)).min(1, 'Select at least one recipient'),
    message: z.string().min(1).max(2000),
    // Rendered as a link in the recipient's bell.
    linkUrl: z
        .string()
        .max(2000)
        .refine((link) => inAppOrWebHref(link) !== null, {
            message: 'The link must be a path in this app (/…) or an http(s) address',
        })
        .optional(),
});

const CreateTaskConfig = z.object({
    title: z.string().min(1).max(300),
    severity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).optional(),
    priority: z.enum(['P0', 'P1', 'P2', 'P3']).optional(),
    assigneeUserId: z.string().optional(),
    linkEntityType: z.string().optional(),
    linkEntityIdField: z.string().optional(),
});

const UpdateStatusConfig = z.object({
    // The executor's STATUS_ALLOWLIST (status-allowlist.ts) only implements
    // Risk / Task / Control — 'Issue' has no handler and always rejects at
    // runtime, so keep it out of the schema: an unrunnable rule must not be
    // persistable.
    entityType: z.enum(['Risk', 'Task', 'Control']),
    field: z.string().min(1),
    toStatus: z.string().min(1),
});

const WebhookConfig = z.object({
    url: z.string().regex(/^https?:\/\//i, 'The webhook address must be an http(s) address').url(),
    method: z.enum(['POST', 'PUT', 'PATCH']).optional(),
    headers: z.record(z.string(), z.string()).optional(),
    /**
     * @deprecated Still ACCEPTED, so an existing API caller keeps working, but
     * never stored here: the usecase moves it to the encrypted column (see
     * `webhook-secret.ts`). Send the top-level `webhookSecret` instead.
     */
    secretRef: z.string().optional(),
});

/**
 * A WEBHOOK rule's HMAC signing key, kept in the encrypted
 * `webhookSecretEncrypted` column and never returned by any read. `null`
 * removes it; absent leaves it as it is.
 */
const WebhookSecret = z.string().trim().min(1).max(512).nullable().optional();

// VR-7 — invoke a sub-flow group's entry rule.
const InvokeSubflowConfig = z.object({
    targetGroupId: z.string().min(1),
});

/**
 * A rule's `(actionType, actionConfig)` pair must agree. We validate the
 * config shape against the declared action type via `superRefine` so a
 * NOTIFY_USER rule can't ship a webhook config.
 */
/**
 * Exported so the usecase can validate a config against the EFFECTIVE action
 * type — the incoming one when supplied, the STORED one otherwise. Zod cannot
 * do that itself (it would need a database read), which is why the schema's
 * superRefine only covers the both-fields-present case and the usecase covers
 * the rest.
 */
/**
 * #3471 — which registered agent runs which workflow, and how the trigger
 * event's fields feed its input.
 *
 * `inputMapping` is a map of INPUT KEY -> EVENT FIELD NAME, never free text.
 * A rule author picks fields the trigger already carries, so what can reach
 * prompt assembly is bounded by the event's shape rather than by what someone
 * typed — and whatever does arrive is injection-scanned at the door (#3468).
 */
const InvokeAgentConfig = z.object({
    agentId: z.string().min(1),
    workflowKey: z.string().min(1),
    inputMapping: z.record(z.string(), z.string()).default({}),
});

export const ACTION_CONFIG_BY_TYPE = {
    NOTIFY_USER: NotifyUserConfig,
    CREATE_TASK: CreateTaskConfig,
    UPDATE_STATUS: UpdateStatusConfig,
    WEBHOOK: WebhookConfig,
    INVOKE_SUBFLOW: InvokeSubflowConfig,
    INVOKE_AGENT: InvokeAgentConfig,
} as const;

// Filter DSL v2 (Epic 4) — a recursive FilterGroup, OR the legacy flat
// equality map for backward compatibility. The evaluator (filters.ts)
// narrows by structure at read time.
const FilterCondition = z.object({
    field: z.string().min(1),
    operator: z.enum(['eq', 'neq', 'in', 'not_in', 'gt', 'lt', 'contains']),
    value: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.array(z.string()),
    ]),
});

// Recursive group: conditions may be leaf conditions or nested groups.
type FilterGroupShape = {
    logic: 'AND' | 'OR';
    conditions: Array<z.infer<typeof FilterCondition> | FilterGroupShape>;
};
const FilterGroup: z.ZodType<FilterGroupShape> = z.lazy(() =>
    z.object({
        logic: z.enum(['AND', 'OR']),
        conditions: z.array(z.union([FilterCondition, FilterGroup])),
    }),
);

const LegacyFlatFilter = z.record(
    z.string(),
    z.union([z.string(), z.number(), z.boolean()]),
);

const TriggerFilter = z.union([FilterGroup, LegacyFlatFilter]).nullable().optional();

// PR-E — time-based trigger schedule (for triggerEvent === 'SCHEDULE').
const ScheduleConfig = z
    .object({
        kind: z.literal('DATE_RELATIVE'),
        target: z.enum(['Evidence', 'ControlException', 'ControlTestPlan']),
        offsetDays: z.number().int().min(0).max(365),
    })
    .nullable()
    .optional();

// SLA (Epic 5) + chain (Epic 7) fields — shared by create/update.
const SlaFields = {
    slaWindowMinutes: z.number().int().min(1).max(525600).nullable().optional(),
    slaBreachActionType: z.nativeEnum(AutomationActionType).nullable().optional(),
    /**
     * Breach-action config. Typed as NotifyUserConfig because NOTIFY_USER is
     * the only breach action the SLA monitor actually executes — anything else
     * is logged and skipped (see sla-monitor.ts).
     *
     * Was `z.record(z.string(), z.unknown())`, which accepted any object at
     * all: a config with no `userIds`, or with ids that are not tenant members,
     * validated cleanly and then failed at 03:00 inside the sweep. Typing it
     * here moves that failure to the moment the operator saves the rule.
     *
     * Validation applies to WRITES only. Rules stored before this landed may
     * hold shapes that would not pass, and rejecting them on READ would make
     * existing rules un-listable and un-editable — locking operators out of the
     * very screen where they would fix them.
     */
    slaBreachConfig: NotifyUserConfig.nullable().optional(),
    nextRuleId: z.string().min(1).nullable().optional(),
    nextRuleDelay: z.number().int().min(0).max(525600).nullable().optional(),
    elseRuleId: z.string().min(1).nullable().optional(),
    scheduleConfig: ScheduleConfig,
};

export const CreateAutomationRuleSchema = z
    .object({
        name: Name,
        description: OptionalDescription,
        triggerEvent: TriggerEvent,
        triggerFilter: TriggerFilter,
        actionType: z.nativeEnum(AutomationActionType),
        actionConfig: z.record(z.string(), z.unknown()),
        webhookSecret: WebhookSecret,
        status: z.nativeEnum(AutomationRuleStatus).optional(),
        priority: z.number().int().min(0).max(1000).optional(),
        ...SlaFields,
    })
    .superRefine((val, ctx) => {
        const schema = ACTION_CONFIG_BY_TYPE[val.actionType];
        const res = schema.safeParse(val.actionConfig);
        if (!res.success) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['actionConfig'],
                message: `Invalid config for ${val.actionType}: ${res.error.issues[0]?.message ?? 'invalid'}`,
            });
        }
    });

export const UpdateAutomationRuleSchema = z
    .object({
        name: Name.optional(),
        description: OptionalDescription,
        triggerEvent: TriggerEvent.optional(),
        triggerFilter: TriggerFilter,
        actionType: z.nativeEnum(AutomationActionType).optional(),
        actionConfig: z.record(z.string(), z.unknown()).optional(),
        webhookSecret: WebhookSecret,
        status: z.nativeEnum(AutomationRuleStatus).optional(),
        priority: z.number().int().min(0).max(1000).optional(),
        ...SlaFields,
    })
    .superRefine((val, ctx) => {
        // Only validate config when BOTH type and config are present together
        // (a partial update of just `priority` carries neither).
        if (val.actionType && val.actionConfig) {
            const res = ACTION_CONFIG_BY_TYPE[val.actionType].safeParse(val.actionConfig);
            if (!res.success) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ['actionConfig'],
                    message: `Invalid config for ${val.actionType}: ${res.error.issues[0]?.message ?? 'invalid'}`,
                });
            }
        }
    });

export type CreateAutomationRuleBody = z.infer<typeof CreateAutomationRuleSchema>;
export type UpdateAutomationRuleBody = z.infer<typeof UpdateAutomationRuleSchema>;
