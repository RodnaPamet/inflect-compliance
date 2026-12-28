'use client';

/**
 * What a project reports on, created or changed (Islestone module 7.4b): the name,
 * how often, the sections a new draft starts with, and who writes it; where the
 * deployment sends reports (7.4c), also the recipient list and whether each period's
 * draft starts by itself. A change names the version the form was opened with; the
 * server's refusal is shown in the dialog with what the person typed kept.
 */
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { useUsableRecipientLists } from '@/components/pm/recipient-lists/use-recipient-lists';
import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { memberLabel, useMembersOf } from '@/components/pm/work-items/data/use-work-config';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { Input } from '@/components/ui/input';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { STATUS_REPORT_FREQUENCIES, STATUS_REPORT_NAME_MAX, STATUS_REPORT_SECTIONS, type StatusReportDefinitionData, type StatusReportFrequencyName, type StatusReportSectionKey } from '@/lib/pm/status/report-types';

import { reportRefusal, useDefinitionWrites } from './use-status-reports';

export interface DefinitionDialogProps {
    projectId: string;
    /** The one to change; absent for a new one. */
    definition?: StatusReportDefinitionData;
    /** Offered as the writer of a new one. */
    viewerId: string;
    /** Whether the deployment sends reports and starts drafts: closed, neither is offered. */
    sending: boolean;
    onClose: () => void;
}

export function DefinitionDialog({ projectId, definition, viewerId, sending, onClose }: DefinitionDialogProps) {
    const t = useTranslations('modules.pm.statusReports');
    const toast = useToast();
    const writes = useDefinitionWrites(projectId);
    const { members } = useMembersOf(projectId);
    const [name, setName] = useState(definition?.name ?? '');
    const [frequency, setFrequency] = useState<StatusReportFrequencyName>(definition?.frequency ?? 'WEEKLY');
    const [sections, setSections] = useState<readonly StatusReportSectionKey[]>(definition?.sections ?? STATUS_REPORT_SECTIONS);
    const [writer, setWriter] = useState<string | null>(definition ? (definition.owner?.userId ?? null) : viewerId);
    const [listId, setListId] = useState<string | null>(definition?.recipientList?.id ?? null);
    const [autoDraft, setAutoDraft] = useState(definition?.autoDraft ?? false);
    const { data: lists } = useUsableRecipientLists(sending ? projectId : null);
    const listOptions = useMemo<ComboboxOption[]>(() => [{ value: '', label: t('form.recipientsNobody') }, ...(lists ?? []).map((l) => ({ value: l.id, label: l.name }))], [lists, t]);
    // The list it has is named from the definition until the lists are read, and when it was archived since.
    const stored = definition?.recipientList;
    const namedList = stored && stored.id === listId ? { value: stored.id, label: stored.archived ? t('form.recipientsArchived', { list: stored.name }) : stored.name } : null;
    const people = useMemo<ComboboxOption[]>(() => [{ value: '', label: t('form.writerNobody') }, ...members.map((m) => ({ value: m.id, label: memberLabel(m) ?? m.id }))], [members, t]);
    // Who writes it now is named from the definition until the members are read, and when they are no longer among them.
    const named = definition?.owner && definition.owner.userId === writer ? { value: definition.owner.userId, label: definition.owner.name ?? t('formerMember') } : null;

    const submit = async (): Promise<string | null> => {
        const input = { name: name.trim(), frequency, sections: STATUS_REPORT_SECTIONS.filter((s) => sections.includes(s)), ownerUserId: writer, ...(sending ? { recipientListId: listId, autoDraft } : {}) };
        if (!input.name) return t('form.nameRequired');
        if (input.sections.length === 0) return t('form.sectionsRequired');
        // A definition whose writer left keeps the choice, held: only turning it on asks for a name.
        if (sending && autoDraft && !writer && !(definition?.autoDraft && !definition.owner)) return t('form.autoDraftWriter');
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
            {sending && (
                <>
                    <div className="flex items-start gap-tight">
                        <Checkbox id="pm-status-report-auto-draft" className="mt-0.5" checked={autoDraft} onCheckedChange={(on) => setAutoDraft(on === true)} aria-describedby="pm-status-report-auto-draft-hint" />
                        <div className="space-y-1">
                            <label htmlFor="pm-status-report-auto-draft" className="text-sm text-content-default">
                                {t('form.autoDraft')}
                            </label>
                            <p id="pm-status-report-auto-draft-hint" className="text-xs text-content-muted">
                                {t('form.autoDraftHint')}
                            </p>
                        </div>
                    </div>
                    <FormField label={t('form.recipients')} description={t('form.recipientsHint')}>
                        <Combobox
                            id="pm-status-report-recipients"
                            selected={listOptions.find((l) => l.value === (listId ?? '')) ?? namedList}
                            setSelected={(l) => setListId(l?.value || null)}
                            options={listOptions}
                            caret
                            placeholder={t('loading')}
                            searchPlaceholder={t('form.searchLists')}
                        />
                    </FormField>
                </>
            )}
        </SettingsFormModal>
    );
}
