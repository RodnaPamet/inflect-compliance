'use client';

/**
 * Initiatives (Islestone module A16d; Islestone's
 * `components/goals/InitiativesView.tsx`, sub-phase 3.2b, same licensor; its
 * owner decisions 212 and 222): every initiative with the goal it serves, its
 * status, lead, due date, health and progress, filtered as the goals list is
 * (and by goal), and its Deleted view with Restore. A viewer the server offers
 * `manage` creates initiatives.
 */
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCallback, useMemo, useState } from 'react';

import { EntityListPage } from '@/components/layout/EntityListPage';
import { memberLabel, useMembers } from '@/components/pm/work-items/data/use-work-config';
import { Button } from '@/components/ui/button';
import { FilterProvider, type FilterType } from '@/components/ui/filter';
import { createColumns } from '@/components/ui/table';
import { TableTitleCell } from '@/components/ui/table-title-cell';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { ROADMAP_PAGES } from '@/lib/pm/goals/paths';
import type { InitiativeSummary, RoadmapAffordances, ViewGoal } from '@/lib/pm/goals/types';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { formatDate } from '@inflect/ui/lib/format-date';

import { InitiativeDialog } from './GoalDialogs';
import { HealthText, ProgressCell, RoadmapTabs } from './goal-parts';
import { useRoadmapFilterContext, useRoadmapListQuery } from './use-goal-filters';
import { useGoalWrites, useInitiativeList } from './use-goals';

export function InitiativesView({
    serverFilters,
    ...props
}: {
    initialInitiatives: InitiativeSummary[];
    goalOptions: ViewGoal[];
    affordances: RoadmapAffordances;
    /** The page's back affordance (the Initiatives page opens from the Roadmap entry's tabs). */
    back?: { smart: true };
    serverFilters?: Record<string, string>;
}) {
    const { filterCtx, filterDefs } = useRoadmapFilterContext({ goals: props.goalOptions }, serverFilters);
    const [deletedView, setDeletedView] = useState(false);
    return (
        <FilterProvider value={filterCtx}>
            {deletedView ? (
                <DeletedInitiatives affordances={props.affordances} onBack={() => setDeletedView(false)} />
            ) : (
                <InitiativesList {...props} filterDefs={filterDefs} onDeleted={() => setDeletedView(true)} />
            )}
        </FilterProvider>
    );
}

function InitiativesList({
    initialInitiatives,
    goalOptions,
    affordances,
    back,
    filterDefs,
    onDeleted,
}: {
    initialInitiatives: InitiativeSummary[];
    goalOptions: ViewGoal[];
    affordances: RoadmapAffordances;
    back?: { smart: true };
    filterDefs: FilterType[];
    onDeleted: () => void;
}) {
    const t = useTranslations('modules.pm.initiatives');
    const tRoadmap = useTranslations('modules.pm.roadmap');
    const push = useGuardedPush();
    const tenantHref = useTenantHref();
    const { byId: members } = useMembers();
    const query = useRoadmapListQuery();
    const { data, error, isLoading } = useInitiativeList(query, query ? undefined : { initiatives: initialInitiatives });
    const [creating, setCreating] = useState(false);
    const goalTitle = useMemo(() => new Map(goalOptions.map((g) => [g.id, g.title])), [goalOptions]);
    const hrefOf = useCallback((id: string) => tenantHref(ROADMAP_PAGES.initiative(id)), [tenantHref]);
    const columns = useMemo(
        () =>
            createColumns<InitiativeSummary>([
                {
                    id: 'name',
                    header: t('col.name'),
                    cell: ({ row }) => (
                        <span className="flex items-center gap-tight">
                            <TableTitleCell href={hrefOf(row.original.id)}>
                                {row.original.name}
                            </TableTitleCell>
                            {row.original.archived && <span className="text-xs text-content-muted">{tRoadmap('archived')}</span>}
                            {row.original.late && <span className="text-xs font-medium text-content-error">{tRoadmap('late')}</span>}
                        </span>
                    ),
                },
                {
                    id: 'goal',
                    header: t('col.goal'),
                    cell: ({ row }) =>
                        row.original.goalId && goalTitle.has(row.original.goalId) ? (
                            // On a phone's card, which is one button, the name is text and not a second link.
                            <TableTitleCell href={tenantHref(ROADMAP_PAGES.goal(row.original.goalId))} className="font-normal">
                                {goalTitle.get(row.original.goalId)}
                            </TableTitleCell>
                        ) : (
                            <span className="text-content-muted">{t('noGoal')}</span>
                        ),
                },
                { id: 'status', header: t('col.status'), cell: ({ row }) => tRoadmap(`status.${row.original.status}`) },
                {
                    id: 'lead',
                    header: t('col.lead'),
                    cell: ({ row }) => (row.original.leadUserId ? (memberLabel(members.get(row.original.leadUserId)) ?? '') : <span className="text-content-muted">{tRoadmap('noLead')}</span>),
                },
                { id: 'dueDate', header: t('col.dueDate'), cell: ({ row }) => <span className="tabular-nums">{formatDate(row.original.dueDate, '')}</span> },
                { id: 'health', header: t('col.health'), cell: ({ row }) => <HealthText health={row.original.health} /> },
                { id: 'progress', header: t('col.progress'), cell: ({ row }) => <ProgressCell name={row.original.name} summary={row.original} /> },
            ]),
        [t, tRoadmap, members, hrefOf, goalTitle, tenantHref],
    );
    return (
        <EntityListPage<InitiativeSummary>
            header={{
                title: t('title'),
                description: t('description'),
                ...(back ? { back } : {}),
                actions: (
                    <>
                        <Button variant="secondary" text={tRoadmap('deletedView')} onClick={onDeleted} />
                        {affordances.manage && <Button id="pm-new-initiative-btn" variant="primary" icon={<Plus className="size-4" aria-hidden />} text={t('new')} onClick={() => setCreating(true)} />}
                    </>
                ),
            }}
            kpis={<RoadmapTabs />}
            filters={{ defs: filterDefs }}
            table={{
                data: data?.initiatives ?? [],
                columns,
                loading: isLoading && !data,
                error: error ? t('loadFailed') : undefined,
                getRowId: (r) => r.id,
                onRowClick: (row) => push(hrefOf(row.original.id)),
                selectionEnabled: false,
                emptyState: query ? t('empty') : t('emptyNone'),
                'data-testid': 'pm-initiatives-table',
            }}
        >
            {affordances.manage && <InitiativeDialog open={creating} onOpenChange={setCreating} goals={goalOptions} />}
        </EntityListPage>
    );
}

function DeletedInitiatives({ affordances, onBack }: { affordances: RoadmapAffordances; onBack: () => void }) {
    const tDel = useTranslations('modules.pm.initiatives');
    const tDelRoadmap = useTranslations('modules.pm.roadmap');
    const writes = useGoalWrites();
    const { data, error, isLoading } = useInitiativeList('?deleted=true');
    const columns = useMemo(
        () =>
            createColumns<InitiativeSummary>([
                { id: 'name', header: tDel('col.name'), cell: ({ row }) => row.original.name },
                { id: 'deletedAt', header: tDel('deleted.deletedAt'), cell: ({ row }) => <span className="tabular-nums">{formatDate(row.original.deletedAt, '')}</span> },
                {
                    id: 'restore',
                    header: tDelRoadmap('actions'),
                    cell: ({ row }) =>
                        affordances.manage ? (
                            <Button variant="secondary" size="sm" text={tDelRoadmap('restore')} aria-label={tDelRoadmap('restoreNamed', { name: row.original.name })} onClick={() => void writes.restore('initiative', row.original.id, row.original.name)} />
                        ) : null,
                },
            ]),
        [affordances.manage, tDel, tDelRoadmap, writes],
    );
    return (
        <EntityListPage<InitiativeSummary>
            header={{ title: tDel('deleted.title'), description: tDel('deleted.description'), actions: <Button variant="secondary" text={tDel('deleted.back')} onClick={onBack} /> }}
            kpis={<RoadmapTabs />}
            table={{
                data: data?.initiatives ?? [],
                columns,
                loading: isLoading,
                error: error ? tDel('loadFailed') : undefined,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                emptyState: tDel('deleted.empty'),
                'data-testid': 'pm-initiatives-deleted-table',
            }}
        />
    );
}
