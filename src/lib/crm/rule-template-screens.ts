/**
 * Pure helpers both screens of CRM's rule templates share (Inflect Business
 * P11.3b2): the organization's template page, where its administrators write
 * templates and their versions, and each workspace's page in CRM's admin
 * section, where a sales manager applies a version and rolls it back. The
 * fields in the order a person reads them, the form a template is written in,
 * and one command id per change. Every value is checked here as the server
 * checks it (`templateValuesRefusal`, the same rule), so a refusal names the
 * field before anything is sent; the server checks again.
 *
 * Client-safe: no React, no server import.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import { CRM_RULE_NUMBERS, type CrmRuleNumber } from './automation-rules';
import {
    CRM_RULE_TEMPLATE_DEFAULTS,
    CRM_RULE_TEMPLATE_NAME_MAX,
    CRM_TEMPLATE_FIELDS,
    templateValuesRefusal,
    type CrmRuleTemplateValues,
    type CrmTemplateApplicationOutcome,
    type CrmTemplateField,
} from './rule-templates';

/** The fields a template carries, in the order both screens show them. */
export const TEMPLATE_FIELDS: readonly CrmTemplateField[] = CRM_TEMPLATE_FIELDS;

/** The numbers a template carries, in the order the form asks for them. */
export const TEMPLATE_NUMBER_FIELDS: readonly CrmRuleNumber[] = ['idleDays', 'cooldownDays', 'dailyLimit', 'taskDueInDays'];

/** Whether a field counts days (shown as "7 days"), rather than follow-ups or text. */
export function isDaysField(field: CrmTemplateField): boolean {
    return field === 'idleDays' || field === 'cooldownDays' || field === 'taskDueInDays';
}

/** Whether a field is one of the numbers (shown as a number), rather than a text. */
export function isNumberField(field: CrmTemplateField): field is CrmRuleNumber {
    return (TEMPLATE_NUMBER_FIELDS as readonly string[]).includes(field);
}

/**
 * One command id per change the person asks for: kept while the same change
 * is sent again after a lost answer, so the server answers with the first
 * result. The server's shape: 8 to 200 letters, digits, `.`, `_`, `:` or `-`.
 */
export function newTemplateCommandId(prefix: string): string {
    const c = globalThis.crypto;
    if (c && typeof c.randomUUID === 'function') return `${prefix}-${c.randomUUID()}`;
    const bytes = new Uint8Array(16);
    c.getRandomValues(bytes);
    return `${prefix}-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** The form a template, or its next version, is written in. */
export interface TemplateForm {
    /** The template's own name (only when writing a new template). */
    name: string;
    label: string;
    taskTitle: string;
    numbers: Record<CrmRuleNumber, string>;
}

export type TemplateFormProblem =
    | { field: 'name'; max: number }
    | { field: 'label'; max: number }
    | { field: 'taskTitle'; max: number }
    | { field: 'number'; number: CrmRuleNumber; min: number; max: number };

/** The form for a new template: the plan's defaults (one follow-up after seven idle days). */
export function newTemplateForm(): TemplateForm {
    return {
        name: '',
        label: '',
        taskTitle: '',
        numbers: {
            idleDays: String(CRM_RULE_TEMPLATE_DEFAULTS.idleDays),
            cooldownDays: String(CRM_RULE_TEMPLATE_DEFAULTS.cooldownDays),
            dailyLimit: String(CRM_RULE_TEMPLATE_DEFAULTS.dailyLimit),
            taskDueInDays: String(CRM_RULE_TEMPLATE_DEFAULTS.taskDueInDays),
        },
    };
}

/** The form for a template's next version, starting from its newest values. */
export function templateFormOf(name: string, values: CrmRuleTemplateValues): TemplateForm {
    return {
        name,
        label: values.label,
        taskTitle: values.taskTitle,
        numbers: {
            idleDays: String(values.idleDays),
            cooldownDays: String(values.cooldownDays),
            dailyLimit: String(values.dailyLimit),
            taskDueInDays: String(values.taskDueInDays),
        },
    };
}

/** One line of text, as the server folds it. */
export function oneLine(text: string): string {
    return text.replace(/\s+/g, ' ').trim();
}

/** One number as typed: a whole number of at most four digits, or NaN. */
function typedNumber(text: string): number {
    const trimmed = text.trim();
    return /^\d{1,4}$/.test(trimmed) ? Number(trimmed) : Number.NaN;
}

/**
 * The form's values, or the first problem in the form's order. `withName`
 * also checks the template's own name, which only a new template carries.
 */
export function templateFormValues(
    form: TemplateForm,
    withName: boolean,
): { ok: true; name: string; values: CrmRuleTemplateValues } | { ok: false; problem: TemplateFormProblem } {
    const name = oneLine(form.name);
    if (withName && (name.length === 0 || name.length > CRM_RULE_TEMPLATE_NAME_MAX)) {
        return { ok: false, problem: { field: 'name', max: CRM_RULE_TEMPLATE_NAME_MAX } };
    }
    const values: CrmRuleTemplateValues = {
        label: oneLine(form.label),
        taskTitle: oneLine(form.taskTitle),
        idleDays: typedNumber(form.numbers.idleDays),
        cooldownDays: typedNumber(form.numbers.cooldownDays),
        dailyLimit: typedNumber(form.numbers.dailyLimit),
        taskDueInDays: typedNumber(form.numbers.taskDueInDays),
    };
    const refusal = templateValuesRefusal(values);
    if (refusal) {
        if (refusal.reason === 'CRM_RULE_TEMPLATE_TEXT') return { ok: false, problem: { field: refusal.field, max: refusal.max } };
        return { ok: false, problem: { field: 'number', number: refusal.field, ...CRM_RULE_NUMBERS[refusal.field] } };
    }
    return { ok: true, name, values };
}

/** Whether two sets of values are the same template configuration. */
export function sameTemplateValues(a: CrmRuleTemplateValues, b: CrmRuleTemplateValues): boolean {
    return TEMPLATE_FIELDS.every((field) => a[field] === b[field]);
}

/**
 * Where a workspace stands with a template, in the words both screens use:
 *   - NOT_APPLIED: it never applied it;
 *   - IN_FORCE: a version is in force on its linked rule (after an apply, or a
 *     rollback that reverted to an earlier version);
 *   - UNLINKED: the link ended (a rollback archived the rule or unlinked it).
 */
export type TemplateStanding = 'NOT_APPLIED' | 'IN_FORCE' | 'UNLINKED';

export const STANDING_VARIANT: Record<TemplateStanding, StatusBadgeVariant> = {
    NOT_APPLIED: 'neutral',
    IN_FORCE: 'success',
    UNLINKED: 'neutral',
};

/** An act's outcome, as both screens show it. Keyed on the server's union, so a new outcome fails tsc here. */
export const OUTCOME_VARIANT: Record<CrmTemplateApplicationOutcome, StatusBadgeVariant> = {
    CREATED: 'success',
    UPDATED: 'success',
    UNCHANGED: 'neutral',
    REVERTED: 'info',
    ARCHIVED: 'neutral',
    UNLINKED: 'neutral',
};
const OUTCOMES = Object.keys(OUTCOME_VARIANT) as CrmTemplateApplicationOutcome[];

/** An outcome the screens know, or null for one recorded by a later build. */
export function outcomeOf(value: string): CrmTemplateApplicationOutcome | null {
    return (OUTCOMES as readonly string[]).includes(value) ? (value as CrmTemplateApplicationOutcome) : null;
}
