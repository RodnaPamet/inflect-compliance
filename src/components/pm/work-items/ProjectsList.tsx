'use client';

/**
 * The PM module's Projects page list: each project the reader sees, its key
 * prefix, its team and whether it is archived, opening the project's work
 * items (Islestone module A3; Islestone's `ProjectsList.tsx`, same licensor;
 * creating a project arrives with the module's settings, A4).
 */
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { EntityListPage } from '@/components/layout/EntityListPage';
import { createColumns } from '@/components/ui/table';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantHref } from '@/lib/tenant-context-provider';
import type { ViewProject } from '@/lib/pm/work-items/types';

export function ProjectsList({ title, projects, teams }: { title: string; projects: ViewProject[]; teams: Array<{ id: string; name: string }> }) {
    const t = useTranslations('modules.pm.workItems');
    const tenantHref = useTenantHref();
    const push = useGuardedPush();
    const teamName = useMemo(() => new Map(teams.map((x) => [x.id, x.name])), [teams]);
    const columns = useMemo(
        () =>
            createColumns<ViewProject>([
                {
                    id: 'name',
                    header: t('projects.col.name'),
                    cell: ({ row }) => (
                        <a href={tenantHref(`/pm/projects/${row.original.keyPrefix}`)} className="text-content-emphasis hover:underline">
                            {row.original.name}
                        </a>
                    ),
                },
                { id: 'key', header: t('projects.col.key'), cell: ({ row }) => <span className="font-mono text-xs">{row.original.keyPrefix}</span> },
                { id: 'team', header: t('projects.col.team'), cell: ({ row }) => teamName.get(row.original.teamId) ?? '' },
                { id: 'status', header: t('projects.col.status'), cell: ({ row }) => (row.original.archived ? t('projects.archived') : t('projects.active')) },
            ]),
        [t, tenantHref, teamName],
    );
    return (
        <EntityListPage<ViewProject>
            header={{ title }}
            table={{
                data: projects,
                columns,
                getRowId: (r) => r.id,
                onRowClick: (row) => push(tenantHref(`/pm/projects/${row.original.keyPrefix}`)),
                selectionEnabled: false,
                emptyState: t('projects.empty'),
                'data-testid': 'pm-projects-table',
            }}
        />
    );
}
