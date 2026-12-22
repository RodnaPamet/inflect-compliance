'use client';

/**
 * The PM module's settings → a team's workflow. The states are listed by
 * category in workflow order, and within a category in the team's order. A
 * state is created with a category that never changes afterwards (the
 * trigger refuses it), renamed, moved up or down within its category, made
 * the default, archived or unarchived, and deleted with the undo toast, its
 * work items moving to a state the person chooses. The server keeps one
 * default and a live DONE and CANCELLED state; its refusals are shown as it
 * words them.
 *
 * Islestone module A4a: Islestone's `WorkflowStatesSettings.tsx`, same
 * licensor.
 */
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { EntityListPage } from '@/components/layout/EntityListPage';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { Input } from '@/components/ui/input';
import { createColumns } from '@/components/ui/table';
import { ApiClientError } from '@/lib/pm/data/api-client';
import { WORKFLOW_STATE_CATEGORIES, type WorkflowStateCategory } from '@/lib/pm/work-items/types';

import { refusalText, SETTINGS_PATHS, type PmSettingsAffordances, type SettingsState, type SettingsTeamDetail, useSettingsApi, useTeam } from './settings-data';
import { SettingsFormModal } from './SettingsFormModal';
import { useUndoDelete } from './use-undo-delete';
import { neighbourPosition, orderStates } from './workflow-order';

type Editing = { mode: 'create' } | { mode: 'rename'; state: SettingsState } | null;

export function WorkflowStatesSettings({ teamId, affordances, back }: { teamId: string; affordances: PmSettingsAffordances; back?: PageHeaderBack }) {
    const t = useTranslations('modules.pm.settings');
    const tCategory = useTranslations('modules.pm.workItems.category');
    const toast = useToast();
    const path = SETTINGS_PATHS.team(teamId);
    const { data: team, error, isLoading } = useTeam(teamId);
    const { send, revalidate } = useSettingsApi();
    const undoDelete = useUndoDelete();
    const canManage = affordances.manageWorkConfig;

    const [editing, setEditing] = useState<Editing>(null);
    const [name, setName] = useState('');
    const [category, setCategory] = useState<WorkflowStateCategory>('UNSTARTED');
    const [deleting, setDeleting] = useState<SettingsState | null>(null);
    const [moveTo, setMoveTo] = useState('');

    const ordered = useMemo(() => orderStates(team?.workflowStates ?? []), [team]);
    const categoryOptions: ComboboxOption[] = WORKFLOW_STATE_CATEGORIES.map((c) => ({ value: c, label: tCategory(c) }));

    /** A PATCH to one state; the server's refusal is shown as a toast. */
    const patch = async (state: SettingsState, body: Record<string, unknown>) => {
        try {
            await send('PATCH', SETTINGS_PATHS.state(teamId, state.id), body);
            await revalidate(path);
        } catch (err) {
            toast.error(refusalText(err, t('common.failed')));
        }
    };

    const openDelete = (state: SettingsState) => {
        const live = ordered.filter((s) => s.id !== state.id && !s.archivedAt);
        const target = live.find((s) => s.category === state.category) ?? live.find((s) => s.isDefault) ?? live[0];
        setMoveTo(target?.id ?? '');
        setDeleting(state);
    };

    const confirmDelete = async (): Promise<string | null> => {
        const state = deleting;
        if (!state) return null;
        const query = moveTo ? `?moveToStateId=${encodeURIComponent(moveTo)}` : '';
        undoDelete<SettingsTeamDetail>({
            path,
            without: (current) => current && { ...current, workflowStates: current.workflowStates.filter((s) => s.id !== state.id) },
            deletePath: `${SETTINGS_PATHS.state(teamId, state.id)}${query}`,
            message: t('states.deleted', { name: state.name }),
        });
        return null;
    };

    const columns = useMemo(
        () =>
            createColumns<SettingsState>([
                {
                    id: 'name',
                    header: t('states.col.name'),
                    cell: ({ row }) => (
                        <span className="flex items-center gap-tight">
                            <span className="text-content-emphasis">{row.original.name}</span>
                            {row.original.isDefault && <span className="text-xs text-content-muted">({t('states.default')})</span>}
                        </span>
                    ),
                },
                { id: 'category', header: t('states.col.category'), cell: ({ row }) => tCategory(row.original.category) },
                {
                    id: 'status',
                    header: t('states.col.status'),
                    cell: ({ row }) => (row.original.archivedAt ? t('common.archived') : t('common.active')),
                },
                ...(canManage
                    ? [
                          {
                              id: 'actions',
                              header: t('common.actions'),
                              cell: ({ row }: { row: { original: SettingsState } }) => {
                                  const s = row.original;
                                  const up = neighbourPosition(ordered, s, 'up');
                                  const down = neighbourPosition(ordered, s, 'down');
                                  return (
                                      <div className="flex flex-wrap gap-tight">
                                          <Button
                                              variant="ghost"
                                              size="sm"
                                              text={t('states.moveUp')}
                                              aria-label={t('states.moveUpNamed', { name: s.name })}
                                              disabled={!up}
                                              onClick={() => up && void patch(s, { position: up })}
                                          />
                                          <Button
                                              variant="ghost"
                                              size="sm"
                                              text={t('states.moveDown')}
                                              aria-label={t('states.moveDownNamed', { name: s.name })}
                                              disabled={!down}
                                              onClick={() => down && void patch(s, { position: down })}
                                          />
                                          <Button
                                              variant="ghost"
                                              size="sm"
                                              text={t('common.rename')}
                                              aria-label={t('common.renameNamed', { name: s.name })}
                                              onClick={() => {
                                                  setName(s.name);
                                                  setEditing({ mode: 'rename', state: s });
                                              }}
                                          />
                                          {!s.isDefault && !s.archivedAt && (
                                              <Button
                                                  variant="ghost"
                                                  size="sm"
                                                  text={t('states.makeDefault')}
                                                  aria-label={t('states.makeDefaultNamed', { name: s.name })}
                                                  onClick={() => void patch(s, { isDefault: true })}
                                              />
                                          )}
                                          {!s.isDefault && (
                                              <Button
                                                  variant="ghost"
                                                  size="sm"
                                                  text={s.archivedAt ? t('common.unarchive') : t('common.archive')}
                                                  aria-label={s.archivedAt ? t('common.unarchiveNamed', { name: s.name }) : t('common.archiveNamed', { name: s.name })}
                                                  onClick={() => void patch(s, { archived: !s.archivedAt })}
                                              />
                                          )}
                                          {!s.isDefault && (
                                              <Button
                                                  variant="ghost"
                                                  size="sm"
                                                  text={t('common.delete')}
                                                  aria-label={t('common.deleteNamed', { name: s.name })}
                                                  onClick={() => openDelete(s)}
                                              />
                                          )}
                                      </div>
                                  );
                              },
                          },
                      ]
                    : []),
            ]),
        // eslint-disable-next-line react-hooks/exhaustive-deps -- the handlers read the latest render's state
        [t, tCategory, canManage, ordered],
    );

    const submit = async (): Promise<string | null> => {
        if (!editing) return null;
        const value = name.trim();
        if (!value) return t('common.nameRequired');
        try {
            if (editing.mode === 'create') {
                await send('POST', `${path}/workflow-states`, { name: value, category });
            } else {
                await send('PATCH', SETTINGS_PATHS.state(teamId, editing.state.id), { name: value });
            }
            await revalidate(path);
            return null;
        } catch (err) {
            return refusalText(err, t('common.failed'));
        }
    };

    const moveOptions: ComboboxOption[] = ordered
        .filter((s) => s.id !== deleting?.id && !s.archivedAt)
        .map((s) => ({ value: s.id, label: t('states.stateInCategory', { name: s.name, category: tCategory(s.category) }) }));

    const notFound = error instanceof ApiClientError && error.status === 404;
    return (
        <EntityListPage<SettingsState>
            header={{
                title: team ? t('states.title', { team: team.name }) : t('teams.title'),
                description: notFound ? t('states.notFound') : t('states.description'),
                back,
                actions:
                    canManage && team ? (
                        <Button
                            id="pm-new-state-btn"
                            variant="primary"
                            icon={<Plus className="size-4" aria-hidden />}
                            text={t('states.create')}
                            onClick={() => {
                                setName('');
                                setCategory('UNSTARTED');
                                setEditing({ mode: 'create' });
                            }}
                        />
                    ) : undefined,
            }}
            table={{
                data: ordered,
                columns,
                loading: isLoading,
                error: error && !notFound ? t('common.loadFailed') : undefined,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                emptyState: notFound ? t('states.notFound') : t('states.empty'),
                resourceName: (plural: boolean) => (plural ? t('states.resourcePlural') : t('states.resource')),
                'data-testid': 'pm-settings-states-table',
            }}
        >
            <SettingsFormModal
                open={editing !== null}
                onOpenChange={(v) => !v && setEditing(null)}
                title={editing?.mode === 'rename' ? t('states.renameTitle') : t('states.createTitle')}
                submitLabel={editing?.mode === 'rename' ? t('common.save') : t('states.createSubmit')}
                onSubmit={submit}
            >
                <FormField label={t('common.name')} required>
                    <Input id="pm-state-name-input" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} autoFocus />
                </FormField>
                {editing?.mode === 'create' ? (
                    <FormField label={t('states.category')} description={t('states.categoryFixed')}>
                        <Combobox
                            id="pm-state-category-input"
                            selected={categoryOptions.find((o) => o.value === category) ?? null}
                            setSelected={(o) => o && setCategory(o.value as WorkflowStateCategory)}
                            options={categoryOptions}
                            caret
                        />
                    </FormField>
                ) : editing?.mode === 'rename' ? (
                    <p className="text-sm text-content-muted">{t('states.categoryOf', { category: tCategory(editing.state.category) })}</p>
                ) : null}
            </SettingsFormModal>
            <SettingsFormModal
                open={deleting !== null}
                onOpenChange={(v) => !v && setDeleting(null)}
                title={t('states.deleteTitle', { name: deleting?.name ?? '' })}
                description={t('states.deleteBody', { name: deleting?.name ?? '' })}
                submitLabel={t('states.deleteConfirm')}
                onSubmit={confirmDelete}
            >
                <FormField label={t('states.moveItemsTo')}>
                    <Combobox
                        id="pm-state-move-to-input"
                        selected={moveOptions.find((o) => o.value === moveTo) ?? null}
                        setSelected={(o) => o && setMoveTo(o.value)}
                        options={moveOptions}
                        caret
                    />
                </FormField>
            </SettingsFormModal>
        </EntityListPage>
    );
}
