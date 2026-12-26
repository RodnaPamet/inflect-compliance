'use client';

/**
 * The checklists list (Islestone module A33c; Islestone's `ChecklistsView.tsx`, same
 * licensor): the Checklists page's Checklists tab (the workspace's checklists and every
 * visible project's) and a project's own. Each name opens the editor; "Checklist" (a new
 * one) is offered only when the server says the viewer may create one in that scope.
 */
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useMemo, type ReactNode } from 'react';

import { ProjectName } from '@/components/pm/projects/access/PrivateMark';
import { Button } from '@/components/ui/button';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { createColumns } from '@/components/ui/table';
import { TableTitleCell } from '@/components/ui/table-title-cell';
import type { ChecklistSummary } from '@/lib/pm/checklists/types';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { useChecklistList, type ChecklistListScope } from './data/use-checklists';
import { ChecklistsTabs } from './record/ChecklistsTabs';

export interface ChecklistsViewProps {
    scope: ChecklistListScope;
    title: string;
    description: ReactNode;
    /** The visible projects, for the scope column (the Checklists page). */
    projects?: ReadonlyArray<{ id: string; name: string; keyPrefix: string; isPrivate?: boolean }>;
    /** Where "Checklist" opens a new one; absent when the viewer may not create one here (asked on the server). */
    newHref?: string;
    /** The tabs' base path: `/pm/checklists`, or a project's checklists page. */
    tabsBase: string;
    /** Shown above the table when the scope is read-only (an archived project). */
    readOnlyNote?: string;
    /** The page's back affordance (a project's checklists go back to it). */
    back?: { smart: true };
}

export function ChecklistsView({ scope, title, description, projects, newHref, readOnlyNote, tabsBase, back }: ChecklistsViewProps) {
    const t = useTranslations('modules.pm.checklists');
    const tenantHref = useTenantHref();
    const router = useRouter();
    const { data, error, isLoading } = useChecklistList(scope);
    const projectById = useMemo(() => new Map((projects ?? []).map((p) => [p.id, p])), [projects]);
    const rows = useMemo(() => [...(data ?? [])].sort((a, b) => Number(a.archived) - Number(b.archived) || a.name.localeCompare(b.name)), [data]);

    const columns = useMemo(
        () =>
            createColumns<ChecklistSummary>([
                {
                    id: 'name',
                    header: t('col.name'),
                    cell: ({ row }) => (
                        <TableTitleCell href={tenantHref(`/pm/checklists/${encodeURIComponent(row.original.id)}`)}>
                            {row.original.name}
                        </TableTitleCell>
                    ),
                },
                ...(scope.kind === 'all'
                    ? [
                          {
                              id: 'scope',
                              header: t('col.scope'),
                              cell: ({ row }: { row: { original: ChecklistSummary } }) => {
                                  if (!row.original.projectId) return t('scopeWorkspace');
                                  const of = projectById.get(row.original.projectId);
                                  return of ? <ProjectName isPrivate={of.isPrivate}>{of.name}</ProjectName> : t('scopeProject');
                              },
                          },
                      ]
                    : []),
                { id: 'version', header: t('col.version'), cell: ({ row }) => t('versionNumber', { number: row.original.currentVersionNumber }) },
                { id: 'status', header: t('col.status'), cell: ({ row }) => (row.original.archived ? t('archived') : t('live')) },
            ]),
        [t, tenantHref, scope.kind, projectById],
    );

    return (
        <EntityListPage<ChecklistSummary>
            header={{
                title,
                ...(back ? { back } : {}),
                description: readOnlyNote ? <>{description} {readOnlyNote}</> : description,
                actions: newHref ? <Button variant="primary" icon={<Plus className="size-4" aria-hidden />} text={t('new')} onClick={() => router.push(tenantHref(newHref))} /> : undefined,
            }}
            kpis={<ChecklistsTabs base={tabsBase} />}
            table={{
                data: rows,
                columns,
                loading: isLoading,
                error: error ? t('loadFailed') : undefined,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                emptyState: newHref ? t('emptyEditable') : t('empty'),
                resourceName: (plural: boolean) => (plural ? t('resourcePlural') : t('resource')),
                'data-testid': 'pm-checklists-table',
            }}
        />
    );
}
