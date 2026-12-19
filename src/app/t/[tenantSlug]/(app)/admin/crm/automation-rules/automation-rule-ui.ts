/**
 * Pure helpers for CRM's rules page (Inflect Business P11.3a2): the wire
 * shapes the rule routes answer, the form a rule is made and changed in, and
 * the bodies the routes take. The numbers are checked here as the server
 * checks them (`CRM_RULE_NUMBERS`, the same object), so a refusal names the
 * field before anything is sent; the server checks them again. No React, so
 * each is unit-tested alone.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type {
    CrmAutomationPreview,
    CrmAutomationRuleDetail,
    CrmAutomationRuleView,
} from '@/app-layer/usecases/crm/automation-rules';
import type { CrmAutomationRunOutcome } from '@/app-layer/usecases/crm/automation-sweep';
import type { Wire } from '@/lib/crm/accounting/screens';
import {
    CRM_RULE_DEFAULTS,
    CRM_RULE_LABEL_MAX,
    CRM_RULE_NUMBERS,
    CRM_RULE_TASK_TITLE_MAX,
    type CrmAutomationRuleStatus,
    type CrmRuleNumber,
} from '@/lib/crm/automation-rules';

export type RuleWire = Wire<CrmAutomationRuleView>;
export type RuleDetailWire = Wire<CrmAutomationRuleDetail>;
export type RulePreviewWire = Wire<CrmAutomationPreview>;
export type RuleChangeWire = { rule: RuleDetailWire; changed: boolean };

export const RULES_PATH = '/admin/crm/automation-rules';
/** The list the page reads: archived rules too. */
export const RULES_LIST_PATH = `${RULES_PATH}?includeArchived=true`;
export const RULES_PREVIEW_PATH = `${RULES_PATH}/preview`;

export function rulePath(ruleId: string): string {
    return `${RULES_PATH}/${encodeURIComponent(ruleId)}`;
}

export function ruleStatusPath(ruleId: string): string {
    return `${rulePath(ruleId)}/status`;
}

/** The order the form shows the numbers in. */
export const RULE_NUMBER_FIELDS: readonly CrmRuleNumber[] = ['idleDays', 'cooldownDays', 'dailyLimit', 'taskDueInDays'];

export const RULE_STATUS_VARIANT: Record<CrmAutomationRuleStatus, StatusBadgeVariant> = {
    ENABLED: 'success',
    PAUSED: 'warning',
    ARCHIVED: 'neutral',
};

/** A run's outcomes, as the sweep records them: the server's own type, so one it adds fails tsc here. */
export type RunOutcome = CrmAutomationRunOutcome;
export const RUN_OUTCOME_VARIANT: Record<RunOutcome, StatusBadgeVariant> = {
    SWEPT: 'success',
    AUTHOR_NOT_AUTHORISED: 'error',
    BRAKE: 'warning',
};
export const RUN_OUTCOMES = Object.keys(RUN_OUTCOME_VARIANT) as RunOutcome[];

/** What a preview says the rule would do for one deal, in the order the preview counts them. */
export type PreviewDecision = CrmAutomationPreview['candidates'][number]['decision'];
export const PREVIEW_DECISION_VARIANT: Record<PreviewDecision, StatusBadgeVariant> = {
    FIRE: 'info',
    ALREADY_FIRED: 'neutral',
    COOLDOWN: 'neutral',
    LIMIT_REACHED: 'warning',
};
export const PREVIEW_DECISIONS = Object.keys(PREVIEW_DECISION_VARIANT) as PreviewDecision[];

/** A run outcome the screen knows, or null for one recorded by a later build. */
export function runOutcomeOf(value: string): RunOutcome | null {
    return (RUN_OUTCOMES as readonly string[]).includes(value) ? (value as RunOutcome) : null;
}

export interface RuleForm {
    label: string;
    taskTitle: string;
    /** Only this pipeline's deals, or every pipeline's when null. */
    pipelineId: string | null;
    numbers: Record<CrmRuleNumber, string>;
}

export type RuleFormProblem =
    | { field: 'label' }
    | { field: 'taskTitle' }
    | { field: 'number'; number: CrmRuleNumber; min: number; max: number };

export interface RuleNumbers {
    idleDays: number;
    cooldownDays: number;
    dailyLimit: number;
    taskDueInDays: number;
}

/** The form for a new rule: the plan's defaults (one follow-up after seven idle days). */
export function newRuleForm(): RuleForm {
    return {
        label: '',
        taskTitle: '',
        pipelineId: null,
        numbers: {
            idleDays: String(CRM_RULE_DEFAULTS.idleDays),
            cooldownDays: String(CRM_RULE_DEFAULTS.cooldownDays),
            dailyLimit: String(CRM_RULE_DEFAULTS.dailyLimit),
            taskDueInDays: String(CRM_RULE_DEFAULTS.taskDueInDays),
        },
    };
}

/** The form for a rule as its revision in force says. */
export function ruleFormOf(rule: RuleWire): RuleForm {
    const c = rule.current.config;
    return {
        label: rule.label,
        taskTitle: c.taskTitle,
        pipelineId: c.pipelineId,
        numbers: {
            idleDays: String(c.idleDays),
            cooldownDays: String(c.cooldownDays),
            dailyLimit: String(c.dailyLimit),
            taskDueInDays: String(c.taskDueInDays),
        },
    };
}

/** One number as typed: a whole number within the server's bounds, or the problem. */
function numberOf(field: CrmRuleNumber, text: string): { ok: true; value: number } | { ok: false; problem: RuleFormProblem } {
    const bounds = CRM_RULE_NUMBERS[field];
    const trimmed = text.trim();
    const value = /^\d{1,4}$/.test(trimmed) ? Number(trimmed) : Number.NaN;
    if (!Number.isInteger(value) || value < bounds.min || value > bounds.max) {
        return { ok: false, problem: { field: 'number', number: field, min: bounds.min, max: bounds.max } };
    }
    return { ok: true, value };
}

/** Every number of the form, or the first problem in the form's order. */
export function ruleNumbersOf(form: RuleForm): { ok: true; numbers: RuleNumbers } | { ok: false; problem: RuleFormProblem } {
    const out: Partial<RuleNumbers> = {};
    for (const field of RULE_NUMBER_FIELDS) {
        const parsed = numberOf(field, form.numbers[field]);
        if (!parsed.ok) return parsed;
        out[field] = parsed.value;
    }
    return { ok: true, numbers: out as RuleNumbers };
}

/** One line of text, as the server folds it. */
function line(text: string): string {
    return text.replace(/\s+/g, ' ').trim();
}

function textProblem(form: RuleForm): RuleFormProblem | null {
    const label = line(form.label);
    if (!label || label.length > CRM_RULE_LABEL_MAX) return { field: 'label' };
    const title = line(form.taskTitle);
    if (!title || title.length > CRM_RULE_TASK_TITLE_MAX) return { field: 'taskTitle' };
    return null;
}

export interface RuleCreateBody extends RuleNumbers {
    label: string;
    taskTitle: string;
    pipelineId: string | null;
}

/** The body that makes a rule. A new rule starts paused: it is turned on once its preview reads right. */
export function createRuleBody(form: RuleForm): { ok: true; body: RuleCreateBody } | { ok: false; problem: RuleFormProblem } {
    const problem = textProblem(form);
    if (problem) return { ok: false, problem };
    const numbers = ruleNumbersOf(form);
    if (!numbers.ok) return numbers;
    return {
        ok: true,
        body: { label: line(form.label), taskTitle: line(form.taskTitle), pipelineId: form.pipelineId, ...numbers.numbers },
    };
}

export type RuleChangeBody = Partial<RuleCreateBody> & { expectedRevision: number };

/**
 * The body that changes a rule: only what differs from its revision in force,
 * with that revision's number. Null when nothing differs.
 */
export function ruleChangeBody(rule: RuleWire, form: RuleForm): { ok: true; body: RuleChangeBody | null } | { ok: false; problem: RuleFormProblem } {
    const problem = textProblem(form);
    if (problem) return { ok: false, problem };
    const numbers = ruleNumbersOf(form);
    if (!numbers.ok) return numbers;
    const c = rule.current.config;
    const body: RuleChangeBody = { expectedRevision: rule.current.revision };
    let changed = false;
    const label = line(form.label);
    if (label !== rule.label) {
        body.label = label;
        changed = true;
    }
    const taskTitle = line(form.taskTitle);
    if (taskTitle !== c.taskTitle) {
        body.taskTitle = taskTitle;
        changed = true;
    }
    if (form.pipelineId !== c.pipelineId) {
        body.pipelineId = form.pipelineId;
        changed = true;
    }
    for (const field of RULE_NUMBER_FIELDS) {
        if (numbers.numbers[field] !== c[field]) {
            body[field] = numbers.numbers[field];
            changed = true;
        }
    }
    return { ok: true, body: changed ? body : null };
}

/**
 * The body that previews the form: over the rule's revision in force when
 * there is one, so the preview counts what the rule has already followed up.
 * A label is not configuration and is not sent; an empty task title previews
 * as the server's placeholder.
 */
export function previewBody(rule: RuleWire | null, form: RuleForm): { ok: true; body: { ruleId: string | null; config: Record<string, unknown> } } | { ok: false; problem: RuleFormProblem } {
    const numbers = ruleNumbersOf(form);
    if (!numbers.ok) return numbers;
    const taskTitle = line(form.taskTitle);
    if (taskTitle.length > CRM_RULE_TASK_TITLE_MAX) return { ok: false, problem: { field: 'taskTitle' } };
    return {
        ok: true,
        body: {
            ruleId: rule?.id ?? null,
            config: { ...numbers.numbers, pipelineId: form.pipelineId, ...(taskTitle ? { taskTitle } : {}) },
        },
    };
}

/** The status a rule may move to from where it is, in the order the sheet offers them. */
export function statusMovesFrom(status: CrmAutomationRuleStatus): CrmAutomationRuleStatus[] {
    if (status === 'ENABLED') return ['PAUSED', 'ARCHIVED'];
    if (status === 'PAUSED') return ['ENABLED', 'ARCHIVED'];
    return [];
}
