'use client';

/**
 * The PM module's settings → Teams: every team, each linking to its workflow;
 * create (the server seeds the workflow and, for a first team, the work item
 * types), rename, and delete with the undo toast (the server refuses a team
 * that still has projects, and the row comes back with its reason).
 *
 * Islestone module A4a: Islestone's `TeamsSettings.tsx`, same licensor, cut
 * to A2's teams (no estimate unit: estimates are a later part).
 */
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { EntityListPage } from '@/components/layout/EntityListPage';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { Input } from '@/components/ui/input';
import { createColumns } from '@/components/ui/table';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { PM_SETTINGS_PAGES, refusalText, SETTINGS_PATHS, type PmSettingsAffordances, type SettingsTeam, useSettingsApi, useTeams } from './settings-data';
import { SettingsFormModal } from './SettingsFormModal';
import { useUndoDelete, withoutRow } from './use-undo-delete';

type Editing = { mode: 'create' } | { mode: 'rename'; team: SettingsTeam } | null;

export function TeamsSettings({ affordances, back }: { affordances: PmSettingsAffordances; back?: PageHeaderBack }) {
    const t = useTranslations('modules.pm.settings');
    const toast = useToast();
    const tenantHref = useTenantHref();
    const { data, error, isLoading } = useTeams();
    const { send, revalidate } = useSettingsApi();
    const undoDelete = useUndoDelete();
    const [editing, setEditing] = useState<Editing>(null);
    const [name, setName] = useState('');
    const canManage = affordances.manageWorkConfig;

    const columns = useMemo(
        () =>
            createColumns<SettingsTeam>([
                {
                    id: 'name',
                    header: t('teams.col.name'),
                    cell: ({ row }) => (
                        <Link href={tenantHref(PM_SETTINGS_PAGES.team(row.original.id))} className="text-content-emphasis hover:underline">
                            {row.original.name}
                        </Link>
                    ),
                },
                {
                    id: 'actions',
                    header: t('common.actions'),
                    cell: ({ row }) => (
                        <div className="flex flex-wrap gap-tight">
                            <Link
                                href={tenantHref(PM_SETTINGS_PAGES.team(row.original.id))}
                                aria-label={t('teams.editWorkflowNamed', { name: row.original.name })}
                                className="text-sm text-content-emphasis hover:underline"
                            >
                                {t('teams.editWorkflow')}
                            </Link>
                            {canManage && (
                                <>
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        text={t('common.rename')}
                                        aria-label={t('common.renameNamed', { name: row.original.name })}
                                        onClick={() => {
                                            setName(row.original.name);
                                            setEditing({ mode: 'rename', team: row.original });
                                        }}
                                    />
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        text={t('common.delete')}
                                        aria-label={t('common.deleteNamed', { name: row.original.name })}
                                        onClick={() =>
                                            undoDelete<SettingsTeam[]>({
                                                path: SETTINGS_PATHS.teams,
                                                without: withoutRow(row.original.id),
                                                deletePath: SETTINGS_PATHS.team(row.original.id),
                                                message: t('teams.deleted', { name: row.original.name }),
                                            })
                                        }
                                    />
                                </>
                            )}
                        </div>
                    ),
                },
            ]),
        [t, tenantHref, canManage, undoDelete],
    );

    const submit = async (): Promise<string | null> => {
        if (!editing) return null;
        const value = name.trim();
        if (!value) return t('common.nameRequired');
        try {
            if (editing.mode === 'create') {
                await send('POST', SETTINGS_PATHS.teams, { name: value });
                toast.success(t('teams.created', { name: value }));
            } else {
                await send('PATCH', SETTINGS_PATHS.team(editing.team.id), { name: value });
            }
            // A first team also seeds the work item types.
            await revalidate(SETTINGS_PATHS.teams, SETTINGS_PATHS.types);
            return null;
        } catch (err) {
            return refusalText(err, t('common.failed'));
        }
    };

    return (
        <EntityListPage<SettingsTeam>
            header={{
                title: t('teams.title'),
                description: t('teams.description'),
                back,
                actions: canManage ? (
                    <Button
                        id="pm-new-team-btn"
                        variant="primary"
                        icon={<Plus className="size-4" aria-hidden />}
                        text={t('teams.create')}
                        onClick={() => {
                            setName('');
                            setEditing({ mode: 'create' });
                        }}
                    />
                ) : undefined,
            }}
            table={{
                data: data ?? [],
                columns,
                loading: isLoading,
                error: error ? t('common.loadFailed') : undefined,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                emptyState: t('teams.empty'),
                resourceName: (plural: boolean) => (plural ? t('teams.resourcePlural') : t('teams.resource')),
                'data-testid': 'pm-settings-teams-table',
            }}
        >
            <SettingsFormModal
                open={editing !== null}
                onOpenChange={(v) => !v && setEditing(null)}
                title={editing?.mode === 'rename' ? t('teams.renameTitle') : t('teams.createTitle')}
                submitLabel={editing?.mode === 'rename' ? t('common.save') : t('teams.createSubmit')}
                onSubmit={submit}
            >
                <FormField label={t('common.name')} required>
                    <Input id="pm-team-name-input" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} autoFocus />
                </FormField>
            </SettingsFormModal>
        </EntityListPage>
    );
}
