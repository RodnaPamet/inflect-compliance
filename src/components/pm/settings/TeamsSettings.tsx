'use client';

/**
 * The PM module's settings → Teams: every team, each linking to its workflow;
 * create (the server seeds the workflow and, for a first team, the work item
 * types), edit (the name and, with A19b, how the team estimates: Points,
 * Hours or Off; changing it moves no value), and delete with the undo toast
 * (the server refuses a team that a project still names, and the row comes back
 * with the projects that hold it, deleted ones with the day they can be restored
 * until: f5).
 *
 * Islestone module A4a: Islestone's `TeamsSettings.tsx`, same licensor.
 */
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCallback, useMemo, useState } from 'react';

import { EntityListPage } from '@/components/layout/EntityListPage';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { createColumns } from '@/components/ui/table';
import { TableTitleCell } from '@/components/ui/table-title-cell';
import { TextLink } from '@/components/ui/text-link';
import { ApiClientError } from '@/lib/pm/data/api-client';
import { DELETED_DAYS, type ProjectOfTeam, type TeamHasProjectsDetails } from '@/lib/pm/work-items/deleted-projects';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { formatDate } from '@inflect/ui/lib/format-date';

import { PM_SETTINGS_PAGES, refusalText, SETTINGS_PATHS, type PmSettingsAffordances, type SettingsTeam, useSettingsApi, useTeams } from './settings-data';
import { SettingsFormModal } from './SettingsFormModal';
import { useUndoDelete, withoutRow } from './use-undo-delete';

type Editing = { mode: 'create' } | { mode: 'edit'; team: SettingsTeam } | null;
const UNIT_CHOICES = ['OFF', 'POINTS', 'HOURS'] as const;
type UnitChoice = (typeof UNIT_CHOICES)[number];

/** What keeps a team from being deleted, when the refusal says (`TEAM_HAS_PROJECTS`). */
function projectsHolding(err: unknown): TeamHasProjectsDetails | null {
    const details = err instanceof ApiClientError ? (err.details as Partial<TeamHasProjectsDetails> | undefined) : undefined;
    return details?.reason === 'TEAM_HAS_PROJECTS' && Array.isArray(details.projects) ? (details as TeamHasProjectsDetails) : null;
}

export function TeamsSettings({ affordances, back }: { affordances: PmSettingsAffordances; back?: PageHeaderBack }) {
    const t = useTranslations('modules.pm.settings');
    const toast = useToast();
    const tenantHref = useTenantHref();
    const { data, error, isLoading } = useTeams();
    const { send, revalidate } = useSettingsApi();
    const undoDelete = useUndoDelete();
    const [editing, setEditing] = useState<Editing>(null);
    const [name, setName] = useState('');
    const [unit, setUnit] = useState<UnitChoice>('OFF');
    const canManage = affordances.manageWorkConfig;

    // The projects that hold a team, by name: live ones first, then archived and deleted ones.
    const heldBy = useCallback(
        (err: unknown, team: string): string | null => {
            const held = projectsHolding(err);
            if (!held) return null;
            const named = (p: ProjectOfTeam) => {
                if (p.status === 'ACTIVE') return p.name;
                return p.status === 'ARCHIVED' ? t('teams.held.archived', { name: p.name }) : t('teams.held.deleted', { name: p.name, date: formatDate(p.restorableUntil) });
            };
            const projects = [
                ...held.projects.map(named),
                ...(held.more > 0 ? [t('teams.held.more', { count: held.more })] : []),
                ...(held.unseen > 0 ? [t('teams.held.unseen', { count: held.unseen })] : []),
            ].join(', ');
            // Only deleted ones: there is nothing to delete first, the team waits for the day.
            const onlyDeleted = held.projects[0]?.status === 'DELETED' && held.unseen === 0;
            return t(onlyDeleted ? 'teams.held.byDeleted' : 'teams.held.byProjects', { team, days: DELETED_DAYS, projects });
        },
        [t],
    );

    const open = (next: Exclude<Editing, null>) => {
        setName(next.mode === 'edit' ? next.team.name : '');
        setUnit(next.mode === 'edit' ? (next.team.estimateUnit ?? 'OFF') : 'OFF');
        setEditing(next);
    };

    const columns = useMemo(
        () =>
            createColumns<SettingsTeam>([
                {
                    id: 'name',
                    header: t('teams.col.name'),
                    cell: ({ row }) => (
                        <TableTitleCell href={tenantHref(PM_SETTINGS_PAGES.team(row.original.id))}>
                            {row.original.name}
                        </TableTitleCell>
                    ),
                },
                {
                    id: 'estimates',
                    header: t('teams.col.estimates'),
                    cell: ({ row }) => <span className="text-sm text-content-muted">{t(`teams.estimateUnit.${row.original.estimateUnit ?? 'OFF'}`)}</span>,
                },
                {
                    id: 'actions',
                    header: t('common.actions'),
                    cell: ({ row }) => (
                        <div className="flex flex-wrap items-center gap-tight">
                            <TextLink
                                href={tenantHref(PM_SETTINGS_PAGES.team(row.original.id))}
                                aria-label={t('teams.editWorkflowNamed', { name: row.original.name })}
                                className="text-sm"
                            >
                                {t('teams.editWorkflow')}
                            </TextLink>
                            {canManage && (
                                <>
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        text={t('common.edit')}
                                        aria-label={t('common.editNamed', { name: row.original.name })}
                                        onClick={() => open({ mode: 'edit', team: row.original })}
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
                                                refusal: (err) => heldBy(err, row.original.name),
                                            })
                                        }
                                    />
                                </>
                            )}
                        </div>
                    ),
                },
            ]),
        [t, tenantHref, canManage, undoDelete, heldBy],
    );

    const submit = async (): Promise<string | null> => {
        if (!editing) return null;
        const value = name.trim();
        if (!value) return t('common.nameRequired');
        try {
            if (editing.mode === 'create') {
                const created = await send<SettingsTeam>('POST', SETTINGS_PATHS.teams, { name: value });
                if (unit !== 'OFF') await send('PATCH', SETTINGS_PATHS.team(created.id), { estimateUnit: unit });
                toast.success(t('teams.created', { name: value }));
            } else {
                const nextUnit = unit === 'OFF' ? null : unit;
                await send('PATCH', SETTINGS_PATHS.team(editing.team.id), {
                    name: value,
                    ...(nextUnit !== (editing.team.estimateUnit ?? null) ? { estimateUnit: nextUnit } : {}),
                });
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
                        onClick={() => open({ mode: 'create' })}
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
                title={editing?.mode === 'edit' ? t('teams.editTitle') : t('teams.createTitle')}
                submitLabel={editing?.mode === 'edit' ? t('common.save') : t('teams.createSubmit')}
                onSubmit={submit}
            >
                <FormField label={t('common.name')} required>
                    <Input id="pm-team-name-input" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
                </FormField>
                <div className="space-y-tight">
                    <Label id="pm-team-estimate-unit-label">{t('teams.estimateUnit.legend')}</Label>
                    <RadioGroup value={unit} onValueChange={(v) => setUnit(v as UnitChoice)} aria-labelledby="pm-team-estimate-unit-label" aria-describedby="pm-team-estimate-unit-hint">
                        {UNIT_CHOICES.map((choice) => (
                            <div key={choice} className="flex items-center gap-tight">
                                <RadioGroupItem id={`pm-team-estimate-unit-${choice}`} value={choice} />
                                <Label htmlFor={`pm-team-estimate-unit-${choice}`}>{t(`teams.estimateUnit.${choice}`)}</Label>
                            </div>
                        ))}
                    </RadioGroup>
                    <p id="pm-team-estimate-unit-hint" className="text-xs text-content-muted">
                        {t('teams.estimateUnit.hint')}
                    </p>
                </div>
            </SettingsFormModal>
        </EntityListPage>
    );
}
