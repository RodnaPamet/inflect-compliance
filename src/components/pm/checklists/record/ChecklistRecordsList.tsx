'use client';

/**
 * The checklist records list (Islestone module A33c; Islestone's
 * `ChecklistRecordsList.tsx`, its owner decision 479, same licensor): the Checklists
 * page's Records tab (every visible project's) and a project's own. Each row opens the
 * record; the status filter narrows it; "Checklist record" starts one where the server
 * said the viewer may record. The first page is the newest; "Load more" reads the next.
 */
import { useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import { useMemo, useState, type ReactNode } from 'react';

import { ProjectName } from '@/components/pm/projects/access/PrivateMark';
import { Button } from '@/components/ui/button';
import { Plus } from 'lucide-react';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { useToast } from '@/components/ui/hooks';
import { useIsGuest } from '@/components/guest/guest-view';
import { createColumns } from '@/components/ui/table';
import { TableTitleCell } from '@/components/ui/table-title-cell';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { apiGet } from '@/lib/api-client';
import { RECORD_STATUSES, recordPage, type ChecklistRecordListData, type ChecklistRecordStatus, type ChecklistRecordSummary } from '@/lib/pm/checklists/record-types';
import { useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';

import { useChecklistRecordList, recordListPath } from '../data/use-checklist-record';
import { ChecklistsTabs } from './ChecklistsTabs';

const StartChecklistRecordDialog = dynamic(() => import('./StartChecklistRecordDialog').then((m) => m.StartChecklistRecordDialog), { ssr: false });

export interface ChecklistRecordsListProps {
    title: string;
    description: ReactNode;
    /** The tabs' base path: `/pm/checklists`, or a project's checklists page. */
    tabsBase: string;
    /** One project's records; absent for every visible project's. */
    projectId?: string;
    /** The visible projects (the project column, and where one may start). */
    projects: ReadonlyArray<{ id: string; name: string; keyPrefix: string; archived: boolean; isPrivate?: boolean }>;
    /** `pm_checklists.record`, asked on the server. */
    canStart: boolean;
    /** The page's back affordance (a project's records go back to it). */
    back?: { smart: true };
}

export function ChecklistRecordsList({ title, description, tabsBase, projectId, projects, canStart, back }: ChecklistRecordsListProps) {
    const t = useTranslations('modules.pm.checklists.records');
    const tStatus = useTranslations('modules.pm.checklists.record');
    const guest = useIsGuest();
    const tenantHref = useTenantHref();
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const [status, setStatus] = useState<ChecklistRecordStatus | 'ALL'>('ALL');
    const [starting, setStarting] = useState(false);
    const query = useMemo(() => ({ ...(projectId ? { projectId } : {}), ...(status === 'ALL' ? {} : { status }) }), [projectId, status]);
    const { data, error, isLoading } = useChecklistRecordList(query);
    // Pages after the first, kept beside the query that read them.
    const [more, setMore] = useState<{ of: string; rows: ChecklistRecordSummary[]; nextCursor: string | null } | null>(null);
    const queryKey = recordListPath(query);
    const extra = more?.of === queryKey ? more : null;
    const rows = useMemo(() => [...(data?.records ?? []), ...(extra?.rows ?? [])], [data, extra]);
    const nextCursor = extra ? extra.nextCursor : (data?.nextCursor ?? null);
    const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
    const startable = useMemo(() => projects.filter((p) => !p.archived && (!projectId || p.id === projectId)), [projects, projectId]);

    async function loadMore() {
        if (!nextCursor) return;
        try {
            const sep = queryKey.includes('?') ? '&' : '?';
            const page = await apiGet<ChecklistRecordListData>(apiUrl(`${queryKey}${sep}cursor=${encodeURIComponent(nextCursor)}`));
            setMore({ of: queryKey, rows: [...(extra?.rows ?? []), ...page.records], nextCursor: page.nextCursor });
        } catch {
            toast.error(t('loadFailed'));
        }
    }

    const columns = useMemo(
        () =>
            createColumns<ChecklistRecordSummary>([
                {
                    id: 'name',
                    header: t('col.record'),
                    cell: ({ row }) => (
                        <TableTitleCell href={tenantHref(recordPage(row.original.id))}>
                            {row.original.name ? `${row.original.checklistName}: ${row.original.name}` : row.original.checklistName}
                        </TableTitleCell>
                    ),
                },
                ...(projectId ? [] : [{ id: 'project', header: t('col.project'), cell: ({ row }: { row: { original: ChecklistRecordSummary } }) => <ProjectName isPrivate={projectById.get(row.original.projectId)?.isPrivate}>{projectById.get(row.original.projectId)?.name ?? ''}</ProjectName> }]),
                { id: 'status', header: t('col.status'), cell: ({ row }) => tStatus(`status.${row.original.status}`) },
                { id: 'progress', header: t('col.progress'), cell: ({ row }) => t('progress', { recorded: row.original.counts.recorded, checks: row.original.counts.checks, failed: row.original.counts.failed }) },
                { id: 'startedBy', header: t('col.startedBy'), cell: ({ row }) => row.original.startedByName ?? t('formerMember') },
                { id: 'startedAt', header: t('col.startedAt'), cell: ({ row }) => formatDateTime(row.original.startedAt) },
            ]),
        [t, tStatus, tenantHref, projectId, projectById],
    );

    return (
        <EntityListPage<ChecklistRecordSummary>
            header={{
                title,
                description,
                ...(back ? { back } : {}),
                actions: canStart && startable.length > 0 ? <Button variant="primary" icon={<Plus className="size-4" aria-hidden />} text={t('new')} onClick={() => setStarting(true)} /> : undefined,
            }}
            table={{
                data: rows,
                columns,
                loading: isLoading,
                error: error ? t('loadFailed') : undefined,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                emptyState: canStart ? t('emptyStartable') : t('empty'),
                resourceName: (plural: boolean) => (plural ? t('resourcePlural') : t('resource')),
                'data-testid': 'pm-checklist-records-table',
            }}
            kpis={
            <div className="flex flex-wrap items-center justify-between gap-tight">
                {/* The other tab is the checklists themselves, which are no guest's (8.4g). */}
                {!guest && <ChecklistsTabs base={tabsBase} />}
                <ToggleGroup
                    ariaLabel={t('statusFilter')}
                    size="sm"
                    options={[{ value: 'ALL', label: t('statusAll') }, ...RECORD_STATUSES.map((s) => ({ value: s, label: tStatus(`status.${s}`) }))]}
                    selected={status}
                    selectAction={(v) => setStatus(v as ChecklistRecordStatus | 'ALL')}
                />
            </div>
            }
            tableFooter={nextCursor ? <Button variant="secondary" text={t('loadMore')} onClick={() => void loadMore()} /> : undefined}
        >
            {starting && <StartChecklistRecordDialog open onOpenChange={setStarting} projects={startable} projectId={projectId} />}
        </EntityListPage>
    );
}
