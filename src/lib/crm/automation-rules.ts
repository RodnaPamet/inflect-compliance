/**
 * CRM's idle-deal rule, as pure rules (Inflect Business P11.3a).
 *
 * A CRM rule is a Platform `AutomationRule` whose `sourceModule` is CRM; its
 * configuration lives in revisions (`CrmAutomationRuleRevision`), each written
 * once. Everything here is pure, so the sweep, the handler and the preview
 * decide a deal exactly the same way, and a test can hold them to it.
 *
 * A deal is IDLE when it is open (not WON or LOST) and has not changed for the
 * rule's `idleDays`. Its idle PERIOD is named by the instant it last changed
 * (`idleSince`, the deal's `updatedAt`): any change to the deal starts a new
 * period, and one period fires the rule at most once (a unique row per rule,
 * deal and period). After a firing for a deal, the rule waits `cooldownDays`
 * before it fires for that deal again, whatever new period has begun; and the
 * rule fires at most `dailyLimit` times in any 24 hours.
 */

/** The one kind of rule CRM has today. */
export const CRM_RULE_KINDS = ['IDLE_DEAL_FOLLOW_UP'] as const;
export type CrmRuleKind = (typeof CRM_RULE_KINDS)[number];

/** The event a CRM rule fires on: a module event, never in the legacy catalogue. */
export const CRM_DEAL_IDLE_EVENT = 'CRM_DEAL_IDLE' as const;

/** What every CRM rule's action configuration says, frozen when the rule is made. */
export const CRM_RULE_ACTION_CONFIG = { module: 'CRM', kind: 'IDLE_DEAL_FOLLOW_UP' } as const;

/** The bounds of each number a revision holds (the table's CHECK holds the same). */
export const CRM_RULE_NUMBERS = {
    idleDays: { min: 1, max: 90 },
    cooldownDays: { min: 0, max: 90 },
    dailyLimit: { min: 1, max: 500 },
    taskDueInDays: { min: 0, max: 30 },
} as const;
export type CrmRuleNumber = keyof typeof CRM_RULE_NUMBERS;

export const CRM_RULE_TASK_TITLE_MAX = 200;

/** A CRM rule's status as a manager sees it; PAUSED is stored as the backbone's DISABLED. */
export const CRM_AUTOMATION_RULE_STATUSES = ['ENABLED', 'PAUSED', 'ARCHIVED'] as const;
export type CrmAutomationRuleStatus = (typeof CRM_AUTOMATION_RULE_STATUSES)[number];
export const CRM_RULE_LABEL_MAX = 80;
/** The prefix every CRM rule's name carries, so it never collides with a legacy rule's in a list. */
export const CRM_RULE_NAME_PREFIX = 'CRM: ';

/** The defaults the plan names: one follow-up after seven idle days. */
export const CRM_RULE_DEFAULTS = {
    idleDays: 7,
    cooldownDays: 7,
    dailyLimit: 50,
    taskDueInDays: 1,
} as const satisfies Record<CrmRuleNumber, number>;

/** One revision's configuration. */
export interface CrmIdleDealRuleConfig {
    ruleKind: CrmRuleKind;
    idleDays: number;
    cooldownDays: number;
    dailyLimit: number;
    /** Only deals of this pipeline, or every pipeline when null. */
    pipelineId: string | null;
    taskTitle: string;
    taskDueInDays: number;
}

const DAY_MS = 86_400_000;

/** Whether a number is a whole number within a field's bounds. */
export function ruleNumberWithin(field: CrmRuleNumber, value: unknown): value is number {
    const bounds = CRM_RULE_NUMBERS[field];
    return typeof value === 'number' && Number.isInteger(value) && value >= bounds.min && value <= bounds.max;
}

/** The name an AutomationRule carries for a CRM rule labelled `label`. */
export function crmRuleName(label: string): string {
    return `${CRM_RULE_NAME_PREFIX}${label}`;
}

/**
 * The name an archived CRM rule carries. `AutomationRule` keeps a name unique
 * per workspace whatever the rule's state, so archiving renames the rule by its
 * id and the label is free again for a new rule (a template applied after a
 * rollback archived its rule, P11.3b).
 */
export function crmArchivedRuleName(label: string, ruleId: string): string {
    return `CRM (archived ${ruleId}): ${label}`;
}

const CRM_RULE_NAME_HEAD = /^CRM(?: \(archived [^)]+\))?: /;

/** The label a CRM rule's name carries, live or archived. */
export function crmRuleLabel(name: string): string {
    const head = CRM_RULE_NAME_HEAD.exec(name);
    return head ? name.slice(head[0].length) : name;
}

/**
 * The configuration's canonical members, in the form its hash is made over
 * (the usecase hashes it; this file stays free of Node built-ins so a screen
 * can import its constants).
 */
export function crmRuleHashInput(config: CrmIdleDealRuleConfig): Record<string, string | number | null> {
    return {
        ruleKind: config.ruleKind,
        idleDays: config.idleDays,
        cooldownDays: config.cooldownDays,
        dailyLimit: config.dailyLimit,
        pipelineId: config.pipelineId,
        taskTitle: config.taskTitle,
        taskDueInDays: config.taskDueInDays,
    };
}

/** The latest instant a deal may have last changed and still be idle at `now`. */
export function idleCutoff(config: Pick<CrmIdleDealRuleConfig, 'idleDays'>, now: Date): Date {
    return new Date(now.getTime() - config.idleDays * DAY_MS);
}

/** The earliest firing for a deal that still holds the rule back at `now`. */
export function cooldownCutoff(config: Pick<CrmIdleDealRuleConfig, 'cooldownDays'>, now: Date): Date {
    return new Date(now.getTime() - config.cooldownDays * DAY_MS);
}

/** The start of the rolling day the daily limit counts. */
export function limitWindowStart(now: Date): Date {
    return new Date(now.getTime() - DAY_MS);
}

/** What the rule would do for one deal, and why. */
export type IdleDealDecision =
    /** The deal is not open (WON or LOST). */
    | 'CLOSED'
    /** Another pipeline than the rule's. */
    | 'NOT_IN_PIPELINE'
    /** Changed too recently to be idle. */
    | 'NOT_IDLE_YET'
    /** This idle period already fired the rule. */
    | 'ALREADY_FIRED'
    /** A firing for this deal is still within the cooldown. */
    | 'COOLDOWN'
    /** The rule's daily limit is used up. */
    | 'LIMIT_REACHED'
    /** The rule fires for this period. */
    | 'FIRE';

export interface IdleDealFacts {
    closed: boolean;
    pipelineId: string;
    /** When the deal last changed: the start of its idle period. */
    idleSince: Date;
    /** Whether a firing exists for this rule, deal and period. */
    firedForPeriod: boolean;
    /** The latest firing of this rule for this deal, any period, or null. */
    lastFiredAt: Date | null;
}

/**
 * Decide one deal for one revision at `now`, given how many firings the rule
 * may still make today. The order is the order a person reads it in: a closed
 * or out-of-scope deal is not the rule's at all; a deal that is not idle yet
 * waits; a period that fired is done; then the cooldown, then the limit.
 */
export function decideIdleDeal(
    config: CrmIdleDealRuleConfig,
    facts: IdleDealFacts,
    now: Date,
    firingsLeftToday: number,
): IdleDealDecision {
    if (facts.closed) return 'CLOSED';
    if (config.pipelineId !== null && facts.pipelineId !== config.pipelineId) return 'NOT_IN_PIPELINE';
    if (facts.idleSince.getTime() > idleCutoff(config, now).getTime()) return 'NOT_IDLE_YET';
    if (facts.firedForPeriod) return 'ALREADY_FIRED';
    if (config.cooldownDays > 0 && facts.lastFiredAt && facts.lastFiredAt.getTime() > cooldownCutoff(config, now).getTime()) {
        return 'COOLDOWN';
    }
    if (firingsLeftToday <= 0) return 'LIMIT_REACHED';
    return 'FIRE';
}

/**
 * The key the follow-up task is created under for one firing: one rule, one
 * deal, one idle period. Within the task engine's key alphabet and length
 * (`CRM_TASK_CREATE_KEY`), so a replay of the same firing returns the task.
 */
export function idleDealTaskKey(ruleId: string, dealId: string, idleSince: Date): string {
    return `auto-${ruleId}-${dealId}-${idleSince.getTime()}`;
}

/**
 * The idempotency key an event is emitted with: the rule's id, the deal, the
 * period, the revision and the sweep run that saw it. A run emits a deal once;
 * two runs (two workers, a retry) each emit, and the firing's own unique row
 * keeps the follow-up to one.
 */
export function idleDealStableKey(input: { dealId: string; idleSince: Date; revision: number; runId: string }): string {
    return `${input.dealId}:${input.idleSince.getTime()}:r${input.revision}:${input.runId}`;
}

/** The data a `CRM_DEAL_IDLE` event carries, as the handler reads it back. */
export interface CrmDealIdleEventData {
    automationRuleId: string;
    revision: number;
    dealId: string;
    idleSince: Date;
    /**
     * The `CrmAutomationRun` that emitted the event (P11.H), so a firing, its
     * execution and its audit row reconcile to one run. Null for an event
     * queued by a build that did not name it.
     */
    runId: string | null;
}

/** Read a `CRM_DEAL_IDLE` event's data, or null when it is not that shape. */
export function parseCrmDealIdleEventData(data: unknown): CrmDealIdleEventData | null {
    if (!data || typeof data !== 'object') return null;
    const d = data as Record<string, unknown>;
    if (typeof d.automationRuleId !== 'string' || d.automationRuleId.length === 0 || d.automationRuleId.length > 64) return null;
    if (typeof d.dealId !== 'string' || d.dealId.length === 0 || d.dealId.length > 64) return null;
    if (typeof d.revision !== 'number' || !Number.isInteger(d.revision) || d.revision < 1) return null;
    if (typeof d.idleSince !== 'string') return null;
    const idleSince = new Date(d.idleSince);
    if (Number.isNaN(idleSince.getTime()) || idleSince.toISOString() !== d.idleSince) return null;
    let runId: string | null = null;
    if (d.runId !== undefined) {
        if (typeof d.runId !== 'string' || d.runId.length === 0 || d.runId.length > 64) return null;
        runId = d.runId;
    }
    return { automationRuleId: d.automationRuleId, revision: d.revision, dealId: d.dealId, idleSince, runId };
}
