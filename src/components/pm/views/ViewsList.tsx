'use client';

/**
 * The PM module's Views page (Islestone module A5c4; Islestone's
 * `ViewsList.tsx`, same licensor): every saved view the member can see, their
 * own personal ones and every shared one in a scope they see, each linking to
 * its page with `?view=<id>`, which applies it. Saving, changing and deleting
 * a view happen on its page (the views menu); this list reads.
 */
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { EntityListPage } from '@/components/layout/EntityListPage';
import { ProjectName } from '@/components/pm/projects/access/PrivateMark';
import { createColumns } from '@/components/ui/table';
import { TableTitleCell } from '@/components/ui/table-title-cell';
import { useSavedViews } from '@/components/pm/work-items/data/use-saved-views';
import type { SavedViewData } from '@/lib/pm/work-items/types';
import { useTenantHref } from '@/lib/tenant-context-provider';

/** The page a view applies to, with the view named in the query. */
export function savedViewHref(view: Pick<SavedViewData, 'id' | 'project'>): string {
    const base = view.project ? `/pm/projects/${encodeURIComponent(view.project.keyPrefix)}` : '/pm/work-items';
    return `${base}?view=${encodeURIComponent(view.id)}`;
}

export function ViewsList({ title }: { title: string }) {
    const tList = useTranslations('modules.pm.views');
    const tenantHref = useTenantHref();
    const { views, truncated, error, isLoading } = useSavedViews(undefined);
    const columns = useMemo(
        () =>
            createColumns<SavedViewData>([
                {
                    id: 'name',
                    header: tList('col.name'),
                    cell: ({ row }) => (
                        <TableTitleCell href={tenantHref(savedViewHref(row.original))}>
                            {row.original.name}
                        </TableTitleCell>
                    ),
                },
                { id: 'scope', header: tList('col.scope'), cell: ({ row }) => (row.original.project ? <ProjectName isPrivate={row.original.project.isPrivate}>{row.original.project.name}</ProjectName> : tList('scopeWorkspace')) },
                { id: 'layout', header: tList('col.layout'), cell: ({ row }) => tList(`layout.${row.original.layout}`) },
                {
                    id: 'visibility',
                    header: tList('col.visibility'),
                    cell: ({ row }) => (row.original.visibility === 'SHARED' ? tList('shared') : tList('personal')),
                },
            ]),
        [tList, tenantHref],
    );
    return (
        <EntityListPage<SavedViewData>
            header={{ title, description: truncated ? tList('truncated') : tList('description') }}
            table={{
                data: views,
                columns,
                loading: isLoading,
                error: error ? tList('loadFailed') : undefined,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                emptyState: tList('empty'),
                resourceName: (plural: boolean) => (plural ? tList('resourcePlural') : tList('resource')),
                'data-testid': 'pm-saved-views-table',
            }}
        />
    );
}
