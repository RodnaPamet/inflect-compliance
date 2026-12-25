'use client';

/**
 * What a project reports on, created or changed (Islestone module 7.4b): the name,
 * how often, the sections a new draft starts with, and who writes it. A change
 * names the version the form was opened with; the server's refusal is shown in the
 * dialog with what the person typed kept.
 */
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { memberLabel, useMembers } from '@/components/pm/work-items/data/use-work-config';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { Input } from '@/components/ui/input';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { STATUS_REPORT_FREQUENCIES, STATUS_REPORT_NAME_MAX, STATUS_REPORT_SECTIONS, type StatusReportDefinitionData, type StatusReportFrequencyName, type StatusReportSectionKey } from '@/lib/pm/status/report-types';

import { reportRefusal, useDefinitionWrites } from './use-status-reports';

export function DefinitionDialog({ projectId, definition, viewerId, onClose }: { projectId: string; /** The one to change; absent for a new one. */ definition?: StatusReportDefinitionData; /** Offered as the writer of a new one. */ viewerId: string; onClose: () => void }) {
    const t = useTranslations('modules.pm.statusReports');
    const toast = useToast();
    const writes = useDefinitionWrites(projectId);
    const { members } = useMembers();
    const [name, setName] = useState(definition?.name ?? '');
    const [frequency, setFrequency] = useState<StatusReportFrequencyName>(definition?.frequency ?? 'WEEKLY');
    const [sections, setSections] = useState<readonly StatusReportSectionKey[]>(definition?.sections ?? STATUS_REPORT_SECTIONS);
    const [writer, setWriter] = useState<string | null>(definition ? (definition.owner?.userId ?? null) : viewerId);
    const people = useMemo<ComboboxOption[]>(() => [{ value: '', label: t('form.writerNobody') }, ...members.map((m) => ({ value: m.id, label: memberLabel(m) ?? m.id }))], [members, t]);
    // Who writes it now is named from the definition until the members are read, and when they are no longer among them.
    const named = definition?.owner && definition.owner.userId === writer ? { value: definition.owner.userId, label: definition.owner.name ?? t('formerMember') } : null;

    const submit = async (): Promise<string | null> => {
        const input = { name: name.trim(), frequency, sections: STATUS_REPORT_SECTIONS.filter((s) => sections.includes(s)), ownerUserId: writer };
        if (!input.name) return t('form.nameRequired');
        if (input.sections.length === 0) return t('form.sectionsRequired');
        try {
            await (definition ? writes.update(definition, input) : writes.create(input));
            toast.success(definition ? t('form.saved') : t('form.created'));
            return null;
        } catch (err) {
            return reportRefusal(err, t('failed'));
        }
    };

    return (
        <SettingsFormModal
            open
            onOpenChange={(open) => !open && onClose()}
            title={definition ? t('form.editTitle') : t('form.createTitle')}
            description={definition ? t('form.editHint') : undefined}
            submitLabel={definition ? t('form.save') : t('form.create')}
            onSubmit={submit}
        >
            <FormField label={t('form.name')} required>
                <Input id="pm-status-report-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={STATUS_REPORT_NAME_MAX} placeholder={t('form.namePlaceholder')} autoFocus />
            </FormField>
            <FormField label={t('form.frequency')} description={t('form.frequencyHint')}>
                <ToggleGroup
                    ariaLabel={t('form.frequency')}
                    options={STATUS_REPORT_FREQUENCIES.map((f) => ({ value: f, label: t(`frequency.${f}`) }))}
                    selected={frequency}
                    selectAction={(f) => setFrequency(f as StatusReportFrequencyName)}
                />
            </FormField>
            <div role="group" aria-labelledby="pm-status-report-sections" className="space-y-tight">
                <p id="pm-status-report-sections" className="text-sm font-medium text-content-emphasis">
                    {t('form.sections')}
                </p>
                <div className="grid grid-cols-1 gap-tight sm:grid-cols-2">
                    {STATUS_REPORT_SECTIONS.map((s) => (
                        <div key={s} className="flex items-center gap-tight">
                            <Checkbox id={`pm-status-report-section-${s}`} checked={sections.includes(s)} onCheckedChange={(on) => setSections((all) => (on === true ? [...all, s] : all.filter((x) => x !== s)))} />
                            <label htmlFor={`pm-status-report-section-${s}`} className="text-sm text-content-default">
                                {t(`sections.${s}`)}
                            </label>
                        </div>
                    ))}
                </div>
            </div>
            <FormField label={t('form.writer')} description={t('form.writerHint')}>
                <Combobox
                    id="pm-status-report-writer"
                    selected={people.find((p) => p.value === (writer ?? '')) ?? named}
                    setSelected={(p) => setWriter(p?.value || null)}
                    options={people}
                    caret
                    placeholder={t('loading')}
                    searchPlaceholder={t('form.searchPeople')}
                />
            </FormField>
        </SettingsFormModal>
    );
}
