'use client';

/**
 * One scope's recipient lists (Islestone module A12g2; Islestone's
 * `RecipientListsView.tsx`, sub-phase 2.7e, same licensor; its owner decisions
 * 138 to 141): the workspace's among the module's settings, a project's on a
 * page of its own. Each list shows its people. Whoever the server lets change
 * the scope's lists (`canManage`) creates and renames them, adds and removes
 * people (removal through the undo toast), archives and restores. A list is
 * never deleted.
 */
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { Heading } from '@inflect/ui/components/ui/typography';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { ProjectName } from '@/components/pm/projects/access/PrivateMark';
import { memberLabel, useMembers, useMembersOf } from '@/components/pm/work-items/data/use-work-config';
import { AwayBadge } from '@/components/pm/work-items/badges';
import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { WhoMayChange } from '@/components/pm/settings/WhoMayChange';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { RECIPIENT_LIST_DESCRIPTION_MAX, RECIPIENT_LIST_NAME_MAX, type RecipientListData } from '@/lib/pm/recipient-lists/types';

import { useRecipientLists, useRecipientListWrites } from './use-recipient-lists';

function ListCard({ list, canManage, writes, onEdit }: { list: RecipientListData; canManage: boolean; writes: ReturnType<typeof useRecipientListWrites>; onEdit: () => void }) {
    const t = useTranslations('modules.pm.recipientLists');
    const { members, byId } = useMembers();
    const { members: offered } = useMembersOf(list.projectId, canManage && !list.archived);
    // No name before the members arrive: "a former member" would be untrue of everybody.
    const nameOf = (id: string) => memberLabel(byId.get(id)) ?? (members.length === 0 ? '…' : t('formerMember'));
    const addable = useMemo<ComboboxOption[]>(
        () => offered.filter((m) => !list.memberUserIds.includes(m.id)).map((m) => ({ value: m.id, label: memberLabel(m) ?? m.id })),
        [offered, list.memberUserIds],
    );
    const canChange = canManage && !list.archived;
    const headingId = `pm-recipient-list-${list.id}`;
    return (
        <section aria-labelledby={headingId} className="space-y-tight rounded-md border border-border-subtle p-default" data-testid="pm-recipient-list">
            <div className="flex flex-wrap items-center justify-between gap-tight">
                <Heading level={2} id={headingId}>
                    {list.name}
                </Heading>
                <span className="flex flex-wrap items-center gap-tight">
                    <span className="text-sm text-content-muted">{t('memberCount', { count: list.memberUserIds.length })}</span>
                    {canChange && <Button variant="ghost" size="sm" text={t('edit')} aria-label={t('editNamed', { name: list.name })} onClick={onEdit} />}
                    {canManage && (
                        <Button
                            variant="ghost"
                            size="sm"
                            text={list.archived ? t('restore') : t('archive')}
                            aria-label={list.archived ? t('restoreNamed', { name: list.name }) : t('archiveNamed', { name: list.name })}
                            onClick={() => void writes.setArchived(list, !list.archived)}
                        />
                    )}
                </span>
            </div>
            {list.description && <p className="text-sm text-content-muted">{list.description}</p>}
            {list.memberUserIds.length === 0 ? (
                <p className="text-sm text-content-muted">{t('noMembers')}</p>
            ) : (
                <ul className="space-y-tight" aria-label={t('membersOf', { name: list.name })}>
                    {list.memberUserIds.map((id) => (
                        <li key={id} className="flex items-center justify-between gap-tight text-sm">
                            <span className="flex flex-wrap items-center gap-tight">
                                {nameOf(id)}
                                <AwayBadge away={byId.get(id)?.away} />
                            </span>
                            {canChange && (
                                <Button variant="ghost" size="sm" text={t('remove')} aria-label={t('removeNamed', { name: nameOf(id), list: list.name })} onClick={() => writes.removeMember(list, id, nameOf(id))} />
                            )}
                        </li>
                    ))}
                </ul>
            )}
            {canChange && (
                <Combobox
                    id={`pm-recipient-list-add-${list.id}`}
                    selected={null}
                    setSelected={(o) => o && void writes.addMember(list, o.value)}
                    options={addable}
                    caret
                    placeholder={t('addPerson')}
                    searchPlaceholder={t('searchMembers')}
                    buttonProps={{ 'aria-label': t('addPersonTo', { name: list.name }) }}
                />
            )}
        </section>
    );
}

export interface RecipientListsViewProps {
    /** The project whose lists these are; null is the workspace. */
    project: { id: string; name: string; isPrivate?: boolean; archived: boolean } | null;
    /** Whether the server lets this viewer change the scope's lists. */
    canManage: boolean;
    back?: PageHeaderBack;
}

export function RecipientListsView({ project, canManage, back }: RecipientListsViewProps) {
    const t = useTranslations('modules.pm.recipientLists');
    const projectId = project?.id ?? null;
    const { data, error, isLoading } = useRecipientLists(projectId);
    const writes = useRecipientListWrites(projectId);
    const [editing, setEditing] = useState<RecipientListData | 'new' | null>(null);
    const [name, setName] = useState('');
    const [text, setText] = useState('');
    const live = (data ?? []).filter((l) => !l.archived);
    const archived = (data ?? []).filter((l) => l.archived);

    const open = (list: RecipientListData | 'new') => {
        setName(list === 'new' ? '' : list.name);
        setText(list === 'new' ? '' : (list.description ?? ''));
        setEditing(list);
    };
    const submit = async (): Promise<string | null> => {
        if (!editing) return null;
        const value = name.trim();
        if (!value) return t('nameRequired');
        const input = { name: value, description: text.trim() || null };
        return editing === 'new' ? writes.create(input) : writes.update(editing, input);
    };
    const cards = (lists: RecipientListData[]) => lists.map((list) => <ListCard key={list.id} list={list} canManage={canManage} writes={writes} onEdit={() => open(list)} />);

    return (
        <DashboardLayout
            header={{
                title: project ? t('projectTitle', { project: project.name }) : t('workspaceTitle'),
                description: project ? <ProjectName isPrivate={project.isPrivate}>{t('projectDescription')}</ProjectName> : t('workspaceDescription'),
                back,
                actions: canManage ? <Button id="pm-new-recipient-list-btn" variant="primary" icon={<Plus className="size-4" aria-hidden />} text={t('create')} onClick={() => open('new')} /> : undefined,
            }}
            data-testid="pm-recipient-lists"
        >
            {!canManage && (project?.archived ? <p className="text-sm text-content-muted">{t('projectArchived')}</p> : <WhoMayChange>{t('readOnly')}</WhoMayChange>)}
            {error && <p role="alert">{t('loadFailed')}</p>}
            {!isLoading && !error && live.length === 0 && <p className="text-sm text-content-muted">{t('empty')}</p>}
            {cards(live)}
            {archived.length > 0 && (
                <details className="space-y-default">
                    <summary className="cursor-pointer text-sm text-content-muted">{t('archivedLists', { count: archived.length })}</summary>
                    <div className="space-y-default pt-tight">{cards(archived)}</div>
                </details>
            )}
            <SettingsFormModal
                open={editing !== null}
                onOpenChange={(v) => !v && setEditing(null)}
                title={editing === 'new' ? t('createTitle') : t('editTitle')}
                description={t('hint')}
                submitLabel={editing === 'new' ? t('createSubmit') : t('save')}
                onSubmit={submit}
            >
                <FormField label={t('name')} required>
                    <Input id="pm-recipient-list-name-input" value={name} onChange={(e) => setName(e.target.value)} maxLength={RECIPIENT_LIST_NAME_MAX} autoFocus />
                </FormField>
                <FormField label={t('descriptionLabel')}>
                    <Textarea id="pm-recipient-list-description-input" rows={2} value={text} onChange={(e) => setText(e.target.value)} maxLength={RECIPIENT_LIST_DESCRIPTION_MAX} />
                </FormField>
            </SettingsFormModal>
        </DashboardLayout>
    );
}
