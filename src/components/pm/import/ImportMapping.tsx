'use client';

/**
 * A CSV import's mapping (Islestone module A39b; Islestone's `ImportView.tsx`,
 * sub-phase 5.5a, same licensor; its owner decisions 726 and 738): where the
 * items go, what each column becomes, the file's status, type and priority
 * values as the target team's states, the types and the priorities, and
 * defaults for the fields an open item must hold. Saved on the import's version.
 * Until a mapping is saved, a status or a type starts as the one of the same name.
 */
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { refusalText, useProjects, useTeam, useWorkItemTypes } from '@/components/pm/settings/settings-data';
import { useProjectCustomFields } from '@/components/pm/work-items/data/use-custom-fields';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FieldGroup } from '@/components/ui/field-group';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import {
    CSV_COLUMN_TARGETS,
    CsvMappingSchema,
    foldValue,
    REPEATABLE_CSV_TARGETS,
    suggestByName,
    WORK_ITEM_PRIORITIES,
    type CsvColumnMapping,
    type CsvDefaults,
    type CsvMapping,
    type ImportPriority,
} from '@/lib/pm/import/csv-mapping';
import type { WorkImportDto } from '@/lib/pm/import/types';
import { Card } from '@inflect/ui/components/ui/card';
import { Heading } from '@inflect/ui/components/ui/typography';

import { ImportTarget } from './ImportTarget';
import { useImportWrites } from './use-imports';

const FIELD_PREFIX = 'customField:';
const VALUE_MAPS = { status: 'statuses', type: 'types', priority: 'priorities' } as const;
type ValueTarget = keyof typeof VALUE_MAPS;

const columnOf = (value: string): CsvColumnMapping =>
    value.startsWith(FIELD_PREFIX) ? { target: 'customField', customFieldId: value.slice(FIELD_PREFIX.length) } : ({ target: value } as CsvColumnMapping);
const valueOf = (column: CsvColumnMapping) => (column.target === 'customField' ? `${FIELD_PREFIX}${column.customFieldId}` : column.target);

/** `columns` with column `at` as `next`; a target only one column may have leaves the column that had it. */
export function withColumn(columns: readonly CsvColumnMapping[], at: number, next: CsvColumnMapping): CsvColumnMapping[] {
    const once = next.target !== 'customField' && !REPEATABLE_CSV_TARGETS.has(next.target);
    return columns.map((c, i) => (i === at ? next : once && c.target === next.target ? { target: 'ignore' } : c));
}

/** A value whose choice the person took away: kept in the draft, so nothing is suggested for it again, and never sent. */
const NO_CHOICE = '';
const withoutEmptied = (map: Readonly<Record<string, string>>) => Object.fromEntries(Object.entries(map).filter(([, value]) => value !== NO_CHOICE));

function initialMapping(imp: WorkImportDto): CsvMapping {
    const headers = imp.file?.headers ?? [];
    return (
        imp.mapping ?? {
            version: 1,
            target: { kind: 'new', teamId: '', name: '', keyPrefix: '' },
            columns: imp.suggested.length === headers.length ? imp.suggested : headers.map(() => ({ target: 'ignore' as const })),
            statuses: {},
            types: {},
            defaultTypeId: '',
            priorities: {},
            defaults: {},
        }
    );
}

export function ImportMapping({ imp }: { imp: WorkImportDto }) {
    const t = useTranslations('modules.pm.import');
    const toast = useToast();
    const { saveMapping } = useImportWrites(imp.id);
    const [draft, setDraft] = useState(() => initialMapping(imp));
    const [busy, setBusy] = useState(false);
    const disabled = !imp.viewer.setMapping || busy;
    const headers = imp.file?.headers ?? [];

    const projects = useProjects();
    const existingId = draft.target.kind === 'existing' ? draft.target.projectId : '';
    const teamId = draft.target.kind === 'new' ? draft.target.teamId : (projects.data?.find((p) => p.id === existingId)?.teamId ?? '');
    const types = useWorkItemTypes();
    const fields = useProjectCustomFields(existingId || undefined);

    const typeOptions = (types.data ?? []).filter((x) => !x.archivedAt).map((x) => ({ value: x.id, label: x.name }));
    const priorityOptions: ComboboxOption[] = WORK_ITEM_PRIORITIES.map((p) => ({ value: p, label: t(`priority.${p}`) }));
    const targetOptions: ComboboxOption[] = [
        ...CSV_COLUMN_TARGETS.map((target) => ({ value: target, label: t(`column.${target}`) })),
        ...fields.map((f) => ({ value: `${FIELD_PREFIX}${f.id}`, label: t('customFieldTarget', { name: f.name }) })),
    ];
    const setDefaults = (change: CsvDefaults) => setDraft((d) => ({ ...d, defaults: { ...d.defaults, ...change } }));
    const dayOf = (day: Date | null) => (day ? (toYMD(day) ?? undefined) : undefined);

    const team = useTeam(teamId);
    const stateOptions = (team.data?.workflowStates ?? []).filter((s) => !s.archivedAt).map((s) => ({ value: s.id, label: s.name }));

    /** The file's values in the column mapped to `target`. */
    const valuesOf = (target: ValueTarget): readonly string[] => {
        const at = draft.columns.findIndex((c) => c.target === target);
        return at < 0 ? [] : (imp.columnValues[String(at)] ?? []);
    };
    // A choice stays, an emptied one (`NO_CHOICE`) too; a mapping saved before suggests nothing.
    const suggested = (target: 'status' | 'type', options: ReadonlyArray<{ value: string; label: string }>) => ({ ...(imp.mapping ? {} : suggestByName(valuesOf(target), options)), ...draft[VALUE_MAPS[target]] });
    const statuses = suggested('status', stateOptions);
    const chosenTypes = suggested('type', typeOptions);

    const save = async () => {
        const parsed = CsvMappingSchema.safeParse({ ...draft, statuses: withoutEmptied(statuses), types: withoutEmptied(chosenTypes), priorities: withoutEmptied(draft.priorities) });
        if (!parsed.success) {
            toast.error(t('mappingInvalid'));
            return;
        }
        setBusy(true);
        try {
            await saveMapping(parsed.data, imp.version);
            toast.success(t('mappingSaved'));
        } catch (err) {
            toast.error(refusalText(err, t('mappingFailed')));
        } finally {
            setBusy(false);
        }
    };

    /** The values of the column mapped to `target`, each with what it becomes. */
    const values = (target: ValueTarget, options: ComboboxOption[], map: Readonly<Record<string, string>>) => (
        <ValueMap target={target} values={valuesOf(target)} map={map} options={options} disabled={disabled} onChange={(key, value) => setDraft((d) => ({ ...d, [VALUE_MAPS[target]]: { ...d[VALUE_MAPS[target]], [key]: value } }))} />
    );

    return (
        <Card as="section" aria-labelledby="pm-import-mapping" className="space-y-default">
            <Heading level={2} id="pm-import-mapping">
                {t('mappingHeading')}
            </Heading>
            <ImportTarget
                value={draft.target}
                disabled={disabled}
                // Another target has other fields and, with another team, other states.
                onChange={(target) => setDraft((d) => ({ ...d, target, columns: d.columns.map((c) => (c.target === 'customField' && target.kind === 'new' ? { target: 'ignore' } : c)) }))}
            />
            <FieldGroup title={t('columns')} gap="sm">
                {headers.map((header, i) => {
                    const name = header || t('untitledColumn', { n: i + 1 });
                    return (
                        <div key={`${header}-${i}`} className="grid grid-cols-1 items-center gap-tight md:grid-cols-3" data-testid="pm-import-column">
                            <span className="text-sm font-medium">{name}</span>
                            <span className="truncate text-sm text-content-muted">{imp.sample.find((row) => (row[i] ?? '').trim() !== '')?.[i] ?? ''}</span>
                            <Combobox
                                id={`pm-import-column-${i}`}
                                disabled={disabled}
                                selected={targetOptions.find((o) => o.value === valueOf(draft.columns[i] ?? { target: 'ignore' })) ?? null}
                                setSelected={(o) => o && setDraft((d) => ({ ...d, columns: withColumn(d.columns, i, columnOf(o.value)) }))}
                                options={targetOptions}
                                caret
                                buttonProps={{ 'aria-label': t('columnTargetOf', { column: name }) }}
                            />
                        </div>
                    );
                })}
            </FieldGroup>
            <FormField label={t('defaultType')} description={t('defaultTypeHint')} required>
                <Combobox
                    id="pm-import-default-type"
                    disabled={disabled}
                    selected={typeOptions.find((o) => o.value === draft.defaultTypeId) ?? null}
                    setSelected={(o) => o && setDraft((d) => ({ ...d, defaultTypeId: o.value }))}
                    options={typeOptions}
                    caret
                    buttonProps={{ 'aria-label': t('defaultType') }}
                />
            </FormField>
            {teamId && values('status', stateOptions, statuses)}
            {values('type', typeOptions, chosenTypes)}
            {values('priority', priorityOptions, draft.priorities)}
            <FieldGroup title={t('defaults')} description={t('defaultsHint')} columns={3}>
                <FormField label={t('defaultDue')}>
                    <DatePicker clearable id="pm-import-default-due" disabled={disabled} value={draft.defaults.dueDate ? parseYMD(draft.defaults.dueDate) : null} onChange={(day) => setDefaults({ dueDate: dayOf(day) })} />
                </FormField>
                <FormField label={t('defaultStart')}>
                    <DatePicker clearable id="pm-import-default-start" disabled={disabled} value={draft.defaults.startDate ? parseYMD(draft.defaults.startDate) : null} onChange={(day) => setDefaults({ startDate: dayOf(day) })} />
                </FormField>
                <FormField label={t('defaultPriority')}>
                    <Combobox
                        id="pm-import-default-priority"
                        disabled={disabled}
                        selected={priorityOptions.find((o) => o.value === draft.defaults.priority) ?? null}
                        setSelected={(o) => setDefaults({ priority: o?.value as ImportPriority | undefined })}
                        options={priorityOptions}
                        caret
                        buttonProps={{ 'aria-label': t('defaultPriority') }}
                    />
                </FormField>
            </FieldGroup>
            {imp.viewer.setMapping && <Button id="pm-import-save-mapping" variant="secondary" text={t('saveMapping')} disabled={busy} loading={busy} onClick={() => void save()} />}
        </Card>
    );
}

function ValueMap({ target, values, map, options, disabled, onChange }: { target: ValueTarget; values: readonly string[]; map: Readonly<Record<string, string>>; options: ComboboxOption[]; disabled: boolean; onChange: (key: string, value: string) => void }) {
    const t = useTranslations('modules.pm.import');
    if (values.length === 0) return null;
    return (
        <FieldGroup title={t(`valuesOf.${target}`)} gap="sm">
            {values.map((value, i) => {
                const key = foldValue(value);
                return (
                    <div key={key} className="grid grid-cols-1 items-center gap-tight md:grid-cols-2">
                        <span className="text-sm">{value}</span>
                        <Combobox
                            id={`pm-import-${target}-${i}`}
                            disabled={disabled}
                            selected={options.find((o) => o.value === map[key]) ?? null}
                            setSelected={(o) => onChange(key, o?.value ?? NO_CHOICE)}
                            options={options}
                            placeholder={t(`unmapped.${target}`)}
                            caret
                            buttonProps={{ 'aria-label': t('valueTargetOf', { value }) }}
                        />
                    </div>
                );
            })}
        </FieldGroup>
    );
}
