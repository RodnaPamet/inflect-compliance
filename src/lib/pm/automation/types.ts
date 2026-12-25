/**
 * What the automation routes answer (Islestone modules A35d, A36a and 6.3d; Islestone's
 * `lib/automation/types.ts`, sub-phase 5.1b, same licensor), and the paths they
 * answer at. Client-safe: the usecases' answers are these types, so a page and
 * the routes cannot drift apart.
 */
import type { AutomationActionTypeName } from './action-config';
import type { ScheduleConfig } from './schedule';

export type AutomationRuleStatusName = 'DRAFT' | 'ENABLED' | 'DISABLED' | 'ARCHIVED';
export type AutomationHoldReason = 'REPEATED_FAILURES' | 'PROJECT_ARCHIVED' | 'SETTING_GONE';
export type AutomationExecutionStatusName = 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'SKIPPED' | 'CANCELLED' | 'TIMED_OUT';

/** A person saves a rule as a draft, on or off; archived is the delete, and a hold is the engine's. */
export const SAVABLE_RULE_STATUSES = ['DRAFT', 'ENABLED', 'DISABLED'] as const;
export type SavableRuleStatus = (typeof SAVABLE_RULE_STATUSES)[number];

export const AUTOMATION_EXECUTION_STATUSES = ['PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'SKIPPED', 'CANCELLED', 'TIMED_OUT'] as const satisfies readonly AutomationExecutionStatusName[];

/** A rule, its configuration decrypted for a reader of automations. */
export interface AutomationRuleData {
    id: string;
    projectId: string | null;
    name: string;
    description: string | null;
    status: AutomationRuleStatusName;
    held: { at: string; reason: AutomationHoldReason } | null;
    triggerEvent: string;
    triggerFilter: unknown;
    conditions: Readonly<Record<string, readonly string[]>> | null;
    /** When a rule on a date or a schedule fires; `null` on every other trigger. */
    scheduleConfig: ScheduleConfig | null;
    /** A recurring rule's next time while it is On. */
    nextFireAt: string | null;
    actionType: AutomationActionTypeName;
    /** `null` when what is stored no longer parses as its action's settings. */
    actionConfig: unknown;
    /** Whose rights the agent has that this rule hands work to: whoever saved it last. `null` on every other rule. */
    asksAsUserId: string | null;
    /** That agent as the workspace's register knows it now: without a name once it was removed, and whether it is active and not stopped. `null` on every other rule. */
    agent: { id: string; name: string | null; ready: boolean } | null;
    nextRuleId: string | null;
    elseRuleId: string | null;
    nextRuleDelayMinutes: number;
    timeoutMinutes: number | null;
    priority: number;
    consecutiveFailures: number;
    version: number;
    lastExecutedAt: string | null;
    createdByUserId: string;
    updatedByUserId: string;
    createdAt: string;
    updatedAt: string;
}

export interface AutomationRuleList {
    /** The newest first. */
    rules: AutomationRuleData[];
    /** The workspace has more rules than one read lists. */
    truncated: boolean;
}

/** One execution: ids, enums, counts and codes, and the refusing usecase's own sentence; never content. */
export interface AutomationExecutionData {
    id: string;
    ruleId: string;
    ruleName: string;
    ruleVersion: number;
    triggerEvent: string;
    entityType: string;
    entityId: string;
    rootExecutionId: string | null;
    sourceExecutionId: string | null;
    depth: number;
    triggeredBy: 'EVENT' | 'NEXT_RULE' | 'MANUAL' | 'SCHEDULE' | 'RECURRING';
    triggeredByUserId: string | null;
    status: AutomationExecutionStatusName;
    failureReason: string | null;
    failureDetail: string | null;
    outcome: unknown;
    payload: unknown;
    startedAt: string | null;
    finishedAt: string | null;
    createdAt: string;
}

export interface AutomationExecutionPage {
    items: AutomationExecutionData[];
    pageInfo: { hasNextPage: boolean; nextCursor: string | null };
}

/** "Test": what the rule would do, writing nothing. */
export interface AutomationDryRunData {
    /** The trigger's filter over the sample event: `null` without a sample. */
    trigger: { sample: 'execution' | 'none'; executionId: string | null; matches: boolean | null };
    /** The item tested, when one was named or the sample is about one. */
    item: { id: string; key: string; title: string } | null;
    /** `null` when the rule has no conditions, or no item was tested. */
    conditions: { met: boolean } | null;
    /** A project's rule, and an item of another project. */
    outOfScope: boolean;
    wouldAct: boolean;
    /** Why it would not act. */
    reason: AutomationDryRunReason | null;
}
export type AutomationDryRunReason = 'OFF' | 'HELD' | 'FILTER_NOT_MATCHED' | 'CONDITIONS_NOT_MET' | 'OUT_OF_SCOPE' | 'ITEM_NOT_FOUND';

/** The hourly limits; `version` is 0 while the workspace has set none. */
export interface AutomationSettingsData {
    workspaceHourlyLimit: number;
    ruleHourlyLimit: number;
    maxWorkspaceHourlyLimit: number;
    maxRuleHourlyLimit: number;
    version: number;
}

/** The windows the figures are read over, in days. */
export const AUTOMATION_ANALYTICS_WINDOWS = [7, 30, 90] as const;

export interface AutomationAnalyticsData {
    windowDays: number;
    totalRules: number;
    enabledRules: number;
    heldRules: number;
    /** One row per day (UTC) that had executions, the oldest first. */
    executions: Array<{ date: string; succeeded: number; failed: number; skipped: number; other: number }>;
    /** The rules run most, at most ten. */
    topRules: Array<{ ruleId: string; name: string | null; count: number; failed: number; successRate: number | null }>;
    /** The rules whose finished executions took longest on average, at most five. */
    slowestRules: Array<{ ruleId: string; name: string | null; averageMs: number; finished: number }>;
    /** The commonest codes of refusals and failures, at most ten. */
    reasons: Array<{ code: string; count: number }>;
    totalExecutions: number;
    /** Succeeded and failed: the rates' one denominator. */
    finishedExecutions: number;
    /** Percentages over finished executions; `null` when none finished. */
    successRate: number | null;
    failureRate: number | null;
    /** More executions than are read: every figure counts the newest alone. */
    truncated: boolean;
}

/** Paths under `/api/t/<slug>`. */
export const AUTOMATION_PATHS = {
    rules: '/pm/automation-rules',
    rule: (id: string) => `/pm/automation-rules/${encodeURIComponent(id)}`,
    dryRun: (id: string) => `/pm/automation-rules/${encodeURIComponent(id)}/dry-run`,
    reTrigger: (id: string) => `/pm/automation-rules/${encodeURIComponent(id)}/re-trigger`,
    executions: '/pm/automation-executions',
    execution: (id: string) => `/pm/automation-executions/${encodeURIComponent(id)}`,
    analytics: (days: number) => `/pm/automation-analytics?days=${days}`,
    settings: '/pm/automation-settings',
} as const;

/** The module's automation pages, below `/t/<slug>`. A rule opens over the list, an execution over the ledger. */
export const AUTOMATION_PAGES = {
    rules: '/pm/automations',
    rule: (id: string) => `/pm/automations?rule=${encodeURIComponent(id)}`,
    executions: '/pm/automations/executions',
    execution: (id: string) => `/pm/automations/executions?execution=${encodeURIComponent(id)}`,
    analytics: '/pm/automations/analytics',
} as const;

/** What the Automations pages offer the viewer (A35e), answered by the server; nothing in the browser asks a role. */
export interface AutomationPageAffordances {
    /** Make, change, turn on and off, run and archive rules, and cancel an execution (`pm_automations.manage`). */
    manage: boolean;
    /** Of the keys a rule may act, test or read with, those the viewer holds ("pm_work_items.edit"): the builder names the others. */
    heldKeys: string[];
    /** Point a rule at a Slack channel: Slack is open on the deployment and the viewer manages integrations (A38e). */
    chatChannels: boolean;
}
