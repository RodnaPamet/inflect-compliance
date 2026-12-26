'use client';

/**
 * Start a checklist record (Islestone module A33c; Islestone's
 * `StartChecklistRecordDialog.tsx`, same licensor): the project, the checklist (the
 * project's own or the workspace's), an optional name, and a signer for each section
 * that asks for a sign-off, the checklist's suggestion first. The record's page opens
 * once it is started.
 */
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';

import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { memberLabel, useMembersOf } from '@/components/pm/work-items/data/use-work-config';
import { RECORD_NAME_MAX, recordPage } from '@/lib/pm/checklists/record-types';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { useChecklist, useChecklistList } from '../data/use-checklists';
import { useChecklistRecordWrites, recordRefusal } from '../data/use-checklist-record';

export interface StartChecklistRecordDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** The projects a record may start in (visible, not archived). */
    projects: ReadonlyArray<{ id: string; name: string; keyPrefix: string }>;
    /** Fixed when the dialog is opened from a project or an item. */
    projectId?: string;
    /** The item the record is carried out against. */
    workItemId?: string;
    /** Chosen already (a checklist's own page). */
    checklistId?: string;
}

export function StartChecklistRecordDialog({ open, onOpenChange, projects, projectId: fixedProjectId, workItemId, checklistId: fixedChecklistId }: StartChecklistRecordDialogProps) {
    const t = useTranslations('modules.pm.checklists.record.start');
    const router = useRouter();
    const tenantHref = useTenantHref();
    const writes = useChecklistRecordWrites();
    const [projectId, setProjectId] = useState(fixedProjectId ?? (projects.length === 1 ? projects[0]!.id : ''));
    const [checklistId, setChecklistId] = useState(fixedChecklistId ?? '');
    const [name, setName] = useState('');
    const [chosen, setChosen] = useState<Record<string, string>>({});
    const { data: all } = useChecklistList({ kind: 'all' });
    const { data: checklist } = useChecklist(open && checklistId ? checklistId : null);

    const projectOptions = useMemo<ComboboxOption[]>(() => projects.map((p) => ({ value: p.id, label: `${p.name} (${p.keyPrefix})` })), [projects]);
    // A project may use its own checklists and the workspace's; archived ones start nothing.
    const checklistOptions = useMemo<ComboboxOption[]>(
        () => (all ?? []).filter((c) => !c.archived && (c.projectId === null || !projectId || c.projectId === projectId)).map((c) => ({ value: c.id, label: c.name })),
        [all, projectId],
    );
    // A project checklist fixes the project.
    const checklistProjectId = (all ?? []).find((c) => c.id === checklistId)?.projectId ?? null;
    const effectiveProjectId = checklistProjectId ?? projectId;
    const { members } = useMembersOf(effectiveProjectId, open);
    const memberOptions = useMemo<ComboboxOption[]>(() => members.map((m) => ({ value: m.id, label: memberLabel(m) ?? m.id })), [members]);
    const signOffSections = (checklist?.id === checklistId ? checklist.current.sections : []).filter((s) => s.signOffRequired);
    const signerOf = (sectionKey: string, suggested: string | null) => chosen[sectionKey] ?? (suggested && members.some((m) => m.id === suggested) ? suggested : '');
    const ready = Boolean(checklistId && effectiveProjectId && signOffSections.every((s) => signerOf(s.sectionKey, s.defaultSignerUserId)));

    return (
        <SettingsFormModal
            open={open}
            onOpenChange={onOpenChange}
            title={t('title')}
            description={t('description')}
            submitLabel={t('submit')}
            submitDisabled={!ready}
            onSubmit={async () => {
                try {
                    const started = await writes.start({
                        checklistId,
                        projectId: effectiveProjectId,
                        ...(workItemId ? { workItemId } : {}),
                        ...(name.trim() ? { name: name.trim() } : {}),
                        ...(signOffSections.length > 0 ? { signers: Object.fromEntries(signOffSections.map((s) => [s.sectionKey, signerOf(s.sectionKey, s.defaultSignerUserId)])) } : {}),
                    });
                    router.push(tenantHref(recordPage(started.id)));
                    return null;
                } catch (err) {
                    return recordRefusal(err, t('failed'));
                }
            }}
        >
            {!fixedProjectId && checklistProjectId === null && (
                <FormField label={t('project')} required>
                    <Combobox id="record-project" selected={projectOptions.find((o) => o.value === projectId) ?? null} setSelected={(o) => setProjectId(o?.value ?? '')} options={projectOptions} placeholder={t('pickProject')} />
                </FormField>
            )}
            {!fixedChecklistId && (
                <FormField label={t('checklist')} required>
                    <Combobox
                        id="record-checklist"
                        selected={checklistOptions.find((o) => o.value === checklistId) ?? null}
                        setSelected={(o) => {
                            setChecklistId(o?.value ?? '');
                            setChosen({});
                        }}
                        options={checklistOptions}
                        placeholder={t('pickChecklist')}
                    />
                </FormField>
            )}
            <FormField label={t('name')} description={t('nameHint')}>
                <Input id="record-name" value={name} maxLength={RECORD_NAME_MAX} onChange={(e) => setName(e.target.value)} />
            </FormField>
            {signOffSections.map((s) => (
                <FormField key={s.sectionKey} label={t('signerFor', { section: s.title })} required>
                    <Combobox
                        id={`record-signer-${s.sectionKey}`}
                        selected={memberOptions.find((o) => o.value === signerOf(s.sectionKey, s.defaultSignerUserId)) ?? null}
                        setSelected={(o) => setChosen((cur) => ({ ...cur, [s.sectionKey]: o?.value ?? '' }))}
                        options={memberOptions}
                        placeholder={t('pickSigner')}
                    />
                </FormField>
            ))}
        </SettingsFormModal>
    );
}
