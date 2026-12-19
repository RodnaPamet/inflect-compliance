/**
 * CRM's rule templates, as pure rules (Inflect Business P11.3b).
 *
 * An organization keeps rule TEMPLATES: configuration packages its
 * administrators write once and each of its workspaces applies to itself. A
 * template carries configuration only: the rule's name, its numbers and the
 * follow-up's title. It never carries a record, a person, a pipeline or a
 * credential, so it means the same thing in every workspace and nothing in it
 * can reach another one's data. A template changes by a new numbered VERSION,
 * written once.
 *
 * A workspace that applies a template gets (or keeps) ONE rule linked to it.
 * Each application records the template's values it applied (its BASELINE).
 * The next application merges three ways, field by field:
 *
 *   - the rule still has the baseline's value: the workspace never changed
 *     it, so the template's new value is taken;
 *   - the rule has another value: the workspace changed it (a LOCAL
 *     OVERRIDE), so its value stays, and a field the template also changed is
 *     reported as kept.
 *
 * A rollback undoes the latest application by the same merge, towards the
 * baseline before it, so a local override survives an apply and a rollback
 * alike. Nothing here deletes or overwrites what a workspace wrote.
 */
import { CRM_RULE_DEFAULTS, CRM_RULE_LABEL_MAX, CRM_RULE_NUMBERS, CRM_RULE_TASK_TITLE_MAX, ruleNumberWithin } from './automation-rules';

/** The fields a template carries, in the order a person reads them. */
export const CRM_TEMPLATE_FIELDS = ['label', 'idleDays', 'cooldownDays', 'dailyLimit', 'taskTitle', 'taskDueInDays'] as const;
export type CrmTemplateField = (typeof CRM_TEMPLATE_FIELDS)[number];

/** A template version's configuration: the rule's name and numbers, and the follow-up's title. */
export interface CrmRuleTemplateValues {
    label: string;
    idleDays: number;
    cooldownDays: number;
    dailyLimit: number;
    taskTitle: string;
    taskDueInDays: number;
}

/** The most templates an organization keeps that are not retired. */
export const CRM_RULE_TEMPLATES_MAX = 50;
/** The most versions one template keeps. */
export const CRM_RULE_TEMPLATE_VERSIONS_MAX = 100;
/** A template's own name, which an organization reads in its list. */
export const CRM_RULE_TEMPLATE_NAME_MAX = 80;

/** The defaults a new template starts from: one follow-up after seven idle days. */
export const CRM_RULE_TEMPLATE_DEFAULTS = {
    idleDays: CRM_RULE_DEFAULTS.idleDays,
    cooldownDays: CRM_RULE_DEFAULTS.cooldownDays,
    dailyLimit: CRM_RULE_DEFAULTS.dailyLimit,
    taskDueInDays: CRM_RULE_DEFAULTS.taskDueInDays,
} as const;

/** Why a template's values are refused, or null when they are a template. */
export type CrmTemplateValuesRefusal =
    | { reason: 'CRM_RULE_TEMPLATE_TEXT'; field: 'label' | 'taskTitle'; max: number }
    | { reason: 'CRM_RULE_TEMPLATE_NUMBER'; field: 'idleDays' | 'cooldownDays' | 'dailyLimit' | 'taskDueInDays'; min: number; max: number };

/** Whether `values` is a template's configuration (text already trimmed to one line). */
export function templateValuesRefusal(values: CrmRuleTemplateValues): CrmTemplateValuesRefusal | null {
    if (values.label.length === 0 || values.label.length > CRM_RULE_LABEL_MAX) {
        return { reason: 'CRM_RULE_TEMPLATE_TEXT', field: 'label', max: CRM_RULE_LABEL_MAX };
    }
    if (values.taskTitle.length === 0 || values.taskTitle.length > CRM_RULE_TASK_TITLE_MAX) {
        return { reason: 'CRM_RULE_TEMPLATE_TEXT', field: 'taskTitle', max: CRM_RULE_TASK_TITLE_MAX };
    }
    for (const field of ['idleDays', 'cooldownDays', 'dailyLimit', 'taskDueInDays'] as const) {
        if (!ruleNumberWithin(field, values[field])) {
            return { reason: 'CRM_RULE_TEMPLATE_NUMBER', field, ...CRM_RULE_NUMBERS[field] };
        }
    }
    return null;
}

/**
 * A person's address written into a template's text (P11.H). A template
 * travels to every workspace of the organization, and the egress rules it is
 * also checked by look for keys and tokens, never for an address, so an
 * e-mail address or an international telephone number is looked for here.
 * Only the rule ids are returned, never the text.
 */
const EMAIL_ADDRESS_IN_TEXT = /[^\s@<>()[\],;:"']+@[^\s@<>()[\],;:"']+\.[^\s@<>()[\],;:"'.]{2,}/u;
const TELEPHONE_NUMBER_IN_TEXT = /\+\d(?:[\s().-]?\d){7,}/u;

export function templatePersonAddressRuleIds(texts: Record<string, string>): string[] {
    const ruleIds: string[] = [];
    const values = Object.values(texts);
    if (values.some((text) => EMAIL_ADDRESS_IN_TEXT.test(text))) ruleIds.push('crm.template.email_address');
    if (values.some((text) => TELEPHONE_NUMBER_IN_TEXT.test(text))) ruleIds.push('crm.template.telephone_number');
    return ruleIds;
}

/** The values' canonical members, in the form a version's hash is made over. */
export function templateValuesHashInput(values: CrmRuleTemplateValues): Record<string, string | number> {
    return {
        label: values.label,
        idleDays: values.idleDays,
        cooldownDays: values.cooldownDays,
        dailyLimit: values.dailyLimit,
        taskTitle: values.taskTitle,
        taskDueInDays: values.taskDueInDays,
    };
}

/** Read stored values back (an application's baseline), or null when they are not a template's. */
export function parseTemplateValues(raw: unknown): CrmRuleTemplateValues | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const r = raw as Record<string, unknown>;
    const keys = Object.keys(r).sort();
    if (keys.join(',') !== [...CRM_TEMPLATE_FIELDS].sort().join(',')) return null;
    if (typeof r.label !== 'string' || typeof r.taskTitle !== 'string') return null;
    const values: CrmRuleTemplateValues = {
        label: r.label,
        idleDays: r.idleDays as number,
        cooldownDays: r.cooldownDays as number,
        dailyLimit: r.dailyLimit as number,
        taskTitle: r.taskTitle,
        taskDueInDays: r.taskDueInDays as number,
    };
    return templateValuesRefusal(values) === null ? values : null;
}

/** One field's outcome in a merge. */
export interface CrmTemplateFieldChange {
    field: CrmTemplateField;
    /** What the rule holds now. */
    current: string | number;
    /** What it will hold after the merge. */
    next: string | number;
    /** What the template asks for. */
    template: string | number;
    /** The workspace changed this field since the template last set it, and keeps its value. */
    keptLocal: boolean;
}

export interface CrmTemplateMerge {
    /** The rule's values after the merge. */
    next: CrmRuleTemplateValues;
    /** Every field the template and the rule disagree on, in field order. */
    fields: CrmTemplateFieldChange[];
    /** The fields that change on the rule. */
    changed: CrmTemplateField[];
    /** The fields the workspace changed itself and keeps, though the template asks otherwise. */
    keptLocal: CrmTemplateField[];
}

/**
 * Merge `incoming` into the rule's `current` values, against `baseline`, the
 * values the template last set (null when the template never set this rule).
 * A field whose current value still equals the baseline takes the incoming
 * value; any other keeps its own. With no baseline every field is the
 * workspace's: nothing changes, and every difference is reported as kept.
 */
export function mergeTemplateValues(
    baseline: CrmRuleTemplateValues | null,
    current: CrmRuleTemplateValues,
    incoming: CrmRuleTemplateValues,
): CrmTemplateMerge {
    const next = { ...current };
    const fields: CrmTemplateFieldChange[] = [];
    const changed: CrmTemplateField[] = [];
    const keptLocal: CrmTemplateField[] = [];
    for (const field of CRM_TEMPLATE_FIELDS) {
        const mine = current[field];
        const theirs = incoming[field];
        if (mine === theirs) continue;
        const untouched = baseline !== null && baseline[field] === mine;
        if (untouched) {
            (next as Record<CrmTemplateField, string | number>)[field] = theirs;
            changed.push(field);
        } else {
            keptLocal.push(field);
        }
        fields.push({ field, current: mine, next: untouched ? theirs : mine, template: theirs, keptLocal: !untouched });
    }
    return { next, fields, changed, keptLocal };
}

/** The fields on which a rule differs from what the template last set: the workspace's own changes. */
export function localOverrides(baseline: CrmRuleTemplateValues, current: CrmRuleTemplateValues): CrmTemplateField[] {
    return CRM_TEMPLATE_FIELDS.filter((field) => baseline[field] !== current[field]);
}

/**
 * What one application of a template does to a workspace, decided before it
 * is written:
 *   - CREATE: no rule is linked (never applied, the link was ended, or its
 *     rule was archived), so a new, paused rule is made from the version;
 *   - UPDATE: the linked rule takes the version's values where the workspace
 *     never changed them;
 *   - UNCHANGED: the version is the one applied last, or the merge changes
 *     nothing on the rule (the baseline still moves to the version).
 */
export type CrmTemplateApplyKind = 'CREATE' | 'UPDATE' | 'UNCHANGED';

/**
 * What a rollback does:
 *   - REVERT: the rule returns to the previous application's values where the
 *     workspace never changed them;
 *   - ARCHIVE: the rollback undoes the application that made the rule, and
 *     the workspace never changed it, so it is archived (runs and follow-ups
 *     stay);
 *   - UNLINK: the rollback undoes the application that made the rule, but the
 *     workspace changed it, so the rule stays as the workspace left it and
 *     only the link to the template ends.
 */
export type CrmTemplateRollbackKind = 'REVERT' | 'ARCHIVE' | 'UNLINK';

/**
 * What one recorded act did to the workspace's rule: an apply CREATED, UPDATED
 * or left it UNCHANGED; a rollback REVERTED it, ARCHIVED it or UNLINKED it.
 */
export type CrmTemplateApplicationOutcome = 'CREATED' | 'UPDATED' | 'UNCHANGED' | 'REVERTED' | 'ARCHIVED' | 'UNLINKED';

/** Decide a rollback of the application whose baseline is `baseline`, given the one before it (or none). */
export function planTemplateRollback(
    baseline: CrmRuleTemplateValues,
    previous: CrmRuleTemplateValues | null,
    current: CrmRuleTemplateValues,
    pipelineScoped: boolean,
): { kind: CrmTemplateRollbackKind; merge: CrmTemplateMerge | null; keptLocal: CrmTemplateField[] } {
    if (previous) {
        const merge = mergeTemplateValues(baseline, current, previous);
        return { kind: 'REVERT', merge, keptLocal: merge.keptLocal };
    }
    const overrides = localOverrides(baseline, current);
    // A rule a workspace scoped to one of its pipelines is changed too, though
    // the template carries no pipeline.
    if (overrides.length === 0 && !pipelineScoped) return { kind: 'ARCHIVE', merge: null, keptLocal: [] };
    return { kind: 'UNLINK', merge: null, keptLocal: overrides };
}

/** The template's default values for a new template, with its two texts. */
export function defaultTemplateValues(label: string, taskTitle: string): CrmRuleTemplateValues {
    return { label, taskTitle, ...CRM_RULE_TEMPLATE_DEFAULTS };
}
