'use client';

/**
 * A CRM rule template's values, as both of its screens show them (Inflect
 * Business P11.3b2): the organization's template page and each workspace's
 * page in CRM's admin section. The fields in the order a person reads them,
 * each with the label the rule form uses, days as days.
 */
import { useTranslations } from 'next-intl';
import type { CrmRuleTemplateValues, CrmTemplateField } from '@/lib/crm/rule-templates';
import { TEMPLATE_FIELDS, isDaysField } from '@/lib/crm/rule-template-screens';

type ModulesT = ReturnType<typeof useTranslations<'modules'>>;

/** A field's label, as the rule form names it. */
export function templateFieldLabel(t: ModulesT, field: CrmTemplateField): string {
    if (field === 'label') return t('crm.settings.automation.labelField');
    if (field === 'taskTitle') return t('crm.settings.automation.taskTitleField');
    return t(`crm.settings.automation.number.${field}` as Parameters<ModulesT>[0]);
}

/** One value of a field, as a person reads it. */
export function templateValueText(t: ModulesT, field: CrmTemplateField, value: string | number): string {
    if (typeof value === 'number' && isDaysField(field)) return t('crm.settings.automation.days', { count: value });
    return String(value);
}

export function RuleTemplateValues({ values, id }: { values: CrmRuleTemplateValues; id: string }) {
    const t = useTranslations('modules');
    return (
        <dl className="grid gap-compact text-sm md:grid-cols-[auto_1fr]" id={id}>
            {TEMPLATE_FIELDS.map((field) => (
                <div key={field} className="contents">
                    <dt className="text-content-muted">{templateFieldLabel(t, field)}</dt>
                    <dd className="break-words text-content-default">{templateValueText(t, field, values[field])}</dd>
                </div>
            ))}
        </dl>
    );
}
