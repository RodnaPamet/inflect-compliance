'use client';

/**
 * Where an import's items go (Islestone module A39b; Islestone's
 * `TargetPicker.tsx`, sub-phase 5.5a, same licensor): a new project of a team,
 * which may keep the source's key prefix, or an existing project.
 */
import { useTranslations } from 'next-intl';

import { useProjects, useTeams } from '@/components/pm/settings/settings-data';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FieldGroup } from '@/components/ui/field-group';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { ToggleGroup } from '@/components/ui/toggle-group';
import type { CsvTarget } from '@/lib/pm/import/csv-mapping';

const NEW_PROJECT = { kind: 'new' as const, teamId: '', name: '', keyPrefix: '' };

export function ImportTarget({ value, onChange, disabled, keyHint }: { value: CsvTarget; onChange: (target: CsvTarget) => void; disabled: boolean; /** What the key prefix is, in the source's words. */ keyHint?: string }) {
    const t = useTranslations('modules.pm.import');
    const teams = useTeams();
    const projects = useProjects();
    const teamOptions: ComboboxOption[] = (teams.data ?? []).map((x) => ({ value: x.id, label: x.name }));
    const projectOptions: ComboboxOption[] = (projects.data ?? []).filter((p) => !p.archivedAt).map((p) => ({ value: p.id, label: `${p.keyPrefix} · ${p.name}` }));
    return (
        <FieldGroup title={t('target')}>
            <ToggleGroup
                ariaLabel={t('target')}
                options={[
                    { value: 'new', label: t('targetNew'), id: 'pm-import-target-new', disabled },
                    { value: 'existing', label: t('targetExisting'), id: 'pm-import-target-existing', disabled },
                ]}
                selected={value.kind}
                selectAction={(kind) => {
                    if (kind !== value.kind) onChange(kind === 'new' ? NEW_PROJECT : { kind: 'existing', projectId: '' });
                }}
            />
            {value.kind === 'new' ? (
                <div className="grid grid-cols-1 gap-default md:grid-cols-3">
                    <FormField label={t('team')} required>
                        <Combobox
                            id="pm-import-target-team"
                            disabled={disabled}
                            selected={teamOptions.find((o) => o.value === value.teamId) ?? null}
                            setSelected={(o) => o && onChange({ ...value, teamId: o.value })}
                            options={teamOptions}
                            caret
                            buttonProps={{ 'aria-label': t('team') }}
                        />
                    </FormField>
                    <FormField label={t('projectName')} required>
                        <Input id="pm-import-target-name" value={value.name} disabled={disabled} maxLength={100} onChange={(e) => onChange({ ...value, name: e.target.value })} />
                    </FormField>
                    <FormField label={t('keyPrefix')} description={keyHint ?? t('keyPrefixHint')} required>
                        <Input id="pm-import-target-prefix" value={value.keyPrefix} disabled={disabled} maxLength={10} onChange={(e) => onChange({ ...value, keyPrefix: e.target.value.toUpperCase() })} />
                    </FormField>
                </div>
            ) : (
                <FormField label={t('project')} description={t('existingHint')} required>
                    <Combobox
                        id="pm-import-target-project"
                        disabled={disabled}
                        selected={projectOptions.find((o) => o.value === value.projectId) ?? null}
                        setSelected={(o) => o && onChange({ kind: 'existing', projectId: o.value })}
                        options={projectOptions}
                        caret
                        buttonProps={{ 'aria-label': t('project') }}
                    />
                </FormField>
            )}
        </FieldGroup>
    );
}
