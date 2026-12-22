'use client';

/**
 * The builder's "When" (Islestone module A35e; Islestone's
 * `builder/TriggerFields.tsx`, sub-phase 5.1b, same licensor, without its
 * schedules, which are A36's): the trigger, one of the events rules hear today,
 * and its filter, conditions on the event's own fields which must all hold. A
 * saved filter the form cannot show as one such group is kept as it is, and said
 * so.
 */
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { Button } from '@/components/ui/button';
import { FieldGroup } from '@/components/ui/field-group';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { AUTOMATION_EVENT_FIELDS } from '@/lib/pm/automation/event-fields';
import { AUTOMATION_EVENT_NAMES, isRuleScopedAutomationEvent, type AutomationEventName } from '@/lib/pm/automation/events';
import { FILTER_OPERATORS, type FilterOperator } from '@/lib/pm/automation/filters';
import type { FilterRow, RuleDraft } from '@/lib/pm/automation/rule-draft';
import { Heading } from '@inflect/ui/components/ui/typography';

import { Choose, ChooseMany, type BuilderOptions, type Option } from './pickers';

/** The server takes at most this many conditions in one group. */
const FILTER_ROWS_MAX = 50;

export function TriggerFields({ draft, setDraft, opts }: { draft: RuleDraft; setDraft: (next: RuleDraft) => void; opts: BuilderOptions }) {
    const t = useTranslations('modules.pm.automations');
    const { projectId, triggerEvent, filterRows } = draft;
    // A cycle is a team's, so only the workspace's rules hear one end; a rule that names it already still shows it. Triggers
    // that need a schedule are not offered until the form can set one (A36c).
    const events = useMemo<Option[]>(
        () => AUTOMATION_EVENT_NAMES.filter((e) => triggerEvent === e || !(isRuleScopedAutomationEvent(e) || (e === 'CYCLE_COMPLETED' && projectId))).map((e) => ({ value: e, label: t(`events.${e}`) })),
        [t, projectId, triggerEvent],
    );
    const fields = useMemo<Option[]>(() => (triggerEvent ? AUTOMATION_EVENT_FIELDS[triggerEvent].map((f) => ({ value: f, label: t(`fields.${f}`) })) : []), [triggerEvent, t]);
    const operators = useMemo<Option[]>(() => FILTER_OPERATORS.map((o) => ({ value: o, label: t(`operators.${o}`) })), [t]);
    const setRows = (rows: FilterRow[]) => setDraft({ ...draft, filterRows: rows });

    return (
        <section aria-labelledby="pm-automation-when" className="space-y-default">
            <Heading level={3} as="h2" id="pm-automation-when">
                {t('builder.when')}
            </Heading>
            <FormField label={t('builder.trigger')} required>
                <Choose
                    id="pm-automation-trigger"
                    value={triggerEvent}
                    options={events}
                    placeholder={t('builder.pickTrigger')}
                    onChange={(v) => setDraft({ ...draft, triggerEvent: v as AutomationEventName | '', filterRows: [], filterKept: null })}
                />
            </FormField>
            {draft.filterKept !== null ? (
                <div className="space-y-tight text-sm" role="note">
                    <p className="text-content-muted">{t('builder.filterKept')}</p>
                    <Button type="button" variant="secondary" text={t('builder.filterReplace')} onClick={() => setDraft({ ...draft, filterKept: null, filterRows: [] })} />
                </div>
            ) : (
                triggerEvent && (
                    <FieldGroup title={t('builder.filter')} description={t('builder.filterHint')} gap="sm">
                        {filterRows.map((row, index) => (
                            <FilterRowFields
                                key={index}
                                index={index}
                                row={row}
                                fields={fields}
                                operators={operators}
                                values={opts.valuesOf(row.field)}
                                onChange={(next) => setRows(filterRows.map((r, i) => (i === index ? next : r)))}
                                onRemove={() => setRows(filterRows.filter((_, i) => i !== index))}
                            />
                        ))}
                        {filterRows.length < FILTER_ROWS_MAX && (
                            <div>
                                <Button type="button" variant="secondary" text={t('builder.addCondition')} onClick={() => setRows([...filterRows, { field: fields[0]?.value ?? '', operator: 'eq', value: '' }])} />
                            </div>
                        )}
                    </FieldGroup>
                )
            )}
        </section>
    );
}

interface FilterRowFieldsProps {
    index: number;
    row: FilterRow;
    fields: readonly Option[];
    operators: readonly Option[];
    /** What the field may be tested against, or `null` for a typed value. */
    values: readonly Option[] | null;
    onChange: (row: FilterRow) => void;
    onRemove: () => void;
}

function FilterRowFields({ index, row, fields, operators, values, onChange, onRemove }: FilterRowFieldsProps) {
    const t = useTranslations('modules.pm.automations');
    const several = row.operator === 'in' || row.operator === 'not_in';
    const valueId = `pm-automation-filter-value-${index}`;
    return (
        <div className="flex flex-wrap items-end gap-tight" data-testid="pm-automation-filter-row">
            <div className="min-w-40 flex-1">
                <FormField label={t('builder.field')}>
                    <Choose id={`pm-automation-filter-field-${index}`} value={row.field} options={fields} placeholder={t('builder.pickField')} onChange={(field) => onChange({ ...row, field, value: '' })} />
                </FormField>
            </div>
            <div className="w-40">
                <FormField label={t('builder.operator')}>
                    <Choose id={`pm-automation-filter-operator-${index}`} value={row.operator} options={operators} placeholder={t('builder.pickValue')} onChange={(op) => onChange({ ...row, operator: (op || 'eq') as FilterOperator })} />
                </FormField>
            </div>
            <div className="min-w-40 flex-1">
                <FormField label={t('builder.value')}>
                    {values === null ? (
                        <Input id={valueId} value={row.value} maxLength={200} onChange={(e) => onChange({ ...row, value: e.target.value })} />
                    ) : several ? (
                        <ChooseMany id={valueId} values={row.value.split(',').map((v) => v.trim())} options={values} placeholder={t('builder.pickValue')} onChange={(v) => onChange({ ...row, value: v.join(',') })} />
                    ) : (
                        <Choose id={valueId} value={row.value} options={values} placeholder={t('builder.pickValue')} onChange={(value) => onChange({ ...row, value })} />
                    )}
                </FormField>
            </div>
            <Button type="button" variant="ghost" text={t('builder.removeCondition')} aria-label={t('builder.removeConditionNamed', { number: index + 1 })} onClick={onRemove} />
        </div>
    );
}
