'use client';

/**
 * The builder's "When" (Islestone modules A35e and A36c; Islestone's
 * `builder/TriggerFields.tsx`, sub-phases 5.1b and 5.1d, same licensor): the
 * trigger, one of the events rules hear today, the date or the schedule of one
 * that no change starts, and its filter, conditions on the event's own fields which must all hold. A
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
import { AUTOMATION_EVENT_NAMES, type AutomationEventName } from '@/lib/pm/automation/events';
import { FILTER_OPERATORS, type FilterOperator } from '@/lib/pm/automation/filters';
import { triggerIsWorkspaceOnly, type FilterRow, type RuleDraft, type ScheduleDraft } from '@/lib/pm/automation/rule-draft';
import { DATE_OFFSET_MAX_DAYS, RECURRING_FREQUENCIES, scheduleKindFor, type ScheduleConfig } from '@/lib/pm/automation/schedule';
import { Heading } from '@inflect/ui/components/ui/typography';

import { Choose, ChooseMany, type BuilderOptions, type Option } from './pickers';

/** The server takes at most this many conditions in one group. */
const FILTER_ROWS_MAX = 50;

export function TriggerFields({ draft, setDraft, opts }: { draft: RuleDraft; setDraft: (next: RuleDraft) => void; opts: BuilderOptions }) {
    const t = useTranslations('modules.pm.automations');
    const { projectId, triggerEvent, filterRows } = draft;
    // A project's rule is not offered what only the workspace's hear; one that names it already still shows it.
    const events = useMemo<Option[]>(
        () => AUTOMATION_EVENT_NAMES.filter((e) => triggerEvent === e || !(triggerIsWorkspaceOnly(e) && projectId)).map((e) => ({ value: e, label: t(`events.${e}`) })),
        [t, projectId, triggerEvent],
    );
    const fields = useMemo<Option[]>(() => (triggerEvent ? AUTOMATION_EVENT_FIELDS[triggerEvent].map((f) => ({ value: f, label: t(`fields.${f}`) })) : []), [triggerEvent, t]);
    const operators = useMemo<Option[]>(() => FILTER_OPERATORS.map((o) => ({ value: o, label: t(`operators.${o}`) })), [t]);
    const schedule = scheduleKindFor(triggerEvent);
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
            {schedule && <ScheduleFields kind={schedule} value={draft.schedule} onChange={(next) => setDraft({ ...draft, schedule: next })} />}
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

const SCHEDULE_WHENS = ['before', 'on', 'after'] as const satisfies readonly ScheduleDraft['when'][];
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;
/** 1 to 28, which every month has, and its last. */
const DAYS_OF_MONTH = [...Array.from({ length: 28 }, (_, i) => String(i + 1)), 'LAST'];
const QUARTER_HOURS: readonly Option[] = Array.from({ length: 96 }, (_, i) => `${String(Math.floor(i / 4)).padStart(2, '0')}:${String((i % 4) * 15).padStart(2, '0')}`).map((time) => ({ value: time, label: time }));

/** When a rule no change starts fires: days from a date, or its own times. */
function ScheduleFields({ kind, value: s, onChange }: { kind: ScheduleConfig['kind']; value: ScheduleDraft; onChange: (next: ScheduleDraft) => void }) {
    const t = useTranslations('modules.pm.automations');
    const set = (next: Partial<ScheduleDraft>) => onChange({ ...s, ...next });
    const labelled = <T extends string | number>(values: readonly T[], label: (v: T) => string): Option[] => values.map((v) => ({ value: String(v), label: label(v) }));
    if (kind === 'DATE') {
        return (
            <FieldGroup title={t('schedule.dateLegend')} description={t('schedule.dateHint')} columns={2}>
                <FormField label={t('schedule.whenLabel')}>
                    <Choose id="pm-automation-schedule-when" value={s.when} options={labelled(SCHEDULE_WHENS, (w) => t(`schedule.when.${w}`))} placeholder={t('builder.pickValue')} onChange={(v) => set({ when: (v || 'on') as ScheduleDraft['when'] })} />
                </FormField>
                {s.when !== 'on' && (
                    <FormField label={t('schedule.days')} description={t('schedule.daysHint', { max: DATE_OFFSET_MAX_DAYS })}>
                        <Input id="pm-automation-schedule-days" type="number" min={1} max={DATE_OFFSET_MAX_DAYS} value={s.days} onChange={(e) => set({ days: e.target.value })} />
                    </FormField>
                )}
            </FieldGroup>
        );
    }
    return (
        <FieldGroup title={t('schedule.recurringLegend')} description={t('schedule.recurringHint')} columns={2}>
            <FormField label={t('schedule.frequencyLabel')}>
                <Choose
                    id="pm-automation-schedule-frequency"
                    value={s.frequency}
                    options={labelled(RECURRING_FREQUENCIES, (f) => t(`schedule.frequency.${f}`))}
                    placeholder={t('builder.pickValue')}
                    onChange={(v) => v && set({ frequency: v as ScheduleDraft['frequency'] })}
                />
            </FormField>
            <FormField label={t('schedule.time')} description={t('schedule.zoneHint')}>
                <Choose id="pm-automation-schedule-time" value={s.time} options={QUARTER_HOURS} placeholder={t('builder.pickValue')} onChange={(v) => v && set({ time: v })} />
            </FormField>
            {s.frequency === 'WEEKLY' && (
                <FormField label={t('schedule.weekdaysLabel')} required>
                    <ChooseMany id="pm-automation-schedule-weekdays" values={s.weekdays.map(String)} options={labelled(WEEKDAYS, (d) => t(`schedule.weekdays.${d}`))} placeholder={t('builder.pickValue')} onChange={(v) => set({ weekdays: v.map(Number) })} />
                </FormField>
            )}
            {s.frequency === 'MONTHLY' && (
                <FormField label={t('schedule.dayOfMonth')}>
                    <Choose id="pm-automation-schedule-day" value={s.dayOfMonth} options={labelled(DAYS_OF_MONTH, (d) => (d === 'LAST' ? t('schedule.lastDay') : d))} placeholder={t('builder.pickValue')} onChange={(v) => v && set({ dayOfMonth: v })} />
                </FormField>
            )}
        </FieldGroup>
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
