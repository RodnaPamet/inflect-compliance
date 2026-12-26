'use client';

/**
 * The PM module's Projects page list: each project the reader sees, its key
 * prefix, its team, its due date (A14c) and whether it is archived, opening the project's work
 * items (Islestone module A3; Islestone's `ProjectsList.tsx`, same licensor).
 * A4b: anyone the server says may create a project (`pm_projects.create`)
 * gets the create, through the settings page's own dialog; the page's server
 * read is refreshed after. A guest who is in none, or whose workspace lets no guests in at
 * the moment, is told so and whom to ask (8.4g).
 */
import { Plus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { useIsGuest } from '@/components/guest/guest-view';
import { ProjectName } from '@/components/pm/projects/access/PrivateMark';
import { ProjectCreateDialog } from '@/components/pm/settings/ProjectCreateDialog';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { createColumns } from '@/components/ui/table';
import { TableTitleCell } from '@/components/ui/table-title-cell';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantHref } from '@/lib/tenant-context-provider';
import type { ViewProject } from '@/lib/pm/work-items/types';

export function ProjectsList({
    title,
    projects,
    teams,
    createProject = false,
    teamsHref,
    offerInitiative = false,
}: {
    title: string;
    projects: ViewProject[];
    teams: Array<{ id: string; name: string }>;
    /** `mayCreateProject`, asked on the server. */
    createProject?: boolean;
    /** The module's Teams settings, for a holder of `pm_admin.view` (asked on the server). */
    teamsHref?: string;
    /** Whether the create dialog offers an initiative (`pm_goals.view`, A16d), asked on the server. */
    offerInitiative?: boolean;
}) {
    const t = useTranslations('modules.pm.workItems');
    const tSettings = useTranslations('modules.pm.settings');
    const router = useRouter();
    const guest = useIsGuest();
    const [creating, setCreating] = useState(false);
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
                        <TableTitleCell href={tenantHref(`/pm/projects/${row.original.keyPrefix}`)}>
                            <ProjectName isPrivate={row.original.isPrivate}>{row.original.name}</ProjectName>
                        </TableTitleCell>
                    ),
                },
                { id: 'key', header: t('projects.col.key'), cell: ({ row }) => <span className="font-mono text-xs">{row.original.keyPrefix}</span> },
                { id: 'team', header: t('projects.col.team'), cell: ({ row }) => teamName.get(row.original.teamId) ?? '' },
                { id: 'dueDate', header: t('projects.col.dueDate'), cell: ({ row }) => <span className="tabular-nums">{formatDate(row.original.dueDate, '')}</span> },
                { id: 'status', header: t('projects.col.status'), cell: ({ row }) => (row.original.archived ? t('projects.archived') : t('projects.active')) },
            ]),
        [t, tenantHref, teamName],
    );
    return (
        <EntityListPage<ViewProject>
            header={{
                title,
                actions: createProject ? (
                    <Button id="pm-new-project-btn" variant="primary" icon={<Plus className="size-4" aria-hidden />} text={tSettings('projects.create')} onClick={() => setCreating(true)} />
                ) : undefined,
            }}
            table={{
                data: projects,
                columns,
                getRowId: (r) => r.id,
                onRowClick: (row) => push(tenantHref(`/pm/projects/${row.original.keyPrefix}`)),
                selectionEnabled: false,
                emptyState: t(guest ? 'projects.emptyForGuest' : 'projects.empty'),
                'data-testid': 'pm-projects-table',
            }}
        >
            {createProject && (
                <ProjectCreateDialog
                    open={creating}
                    onOpenChange={setCreating}
                    teamsHref={teamsHref}
                    offerInitiative={offerInitiative}
                    onCreated={() => router.refresh()}
                />
            )}
        </EntityListPage>
    );
}
