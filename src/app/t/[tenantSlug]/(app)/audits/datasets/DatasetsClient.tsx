'use client';

/**
 * THE CLIENT DATA OF AN AUDIT (Infleqt Audit 6b): one row for each import of a
 * client's file and each attempt at one. The audit is kept in the address, so a
 * link opens the same list. While one runs the list asks again by itself.
 */
import { useCallback, useMemo, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { EntityListPage } from '@/components/layout/EntityListPage';
import { buttonVariants } from '@/components/ui/button-variants';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { TableTitleCell } from '@/components/ui/table-title-cell';
import { createColumns } from '@/components/ui/table';
import { Database, Upload } from 'lucide-react';
import type { DatasetView } from '@/app-layer/usecases/audit-datasets';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { extractMutationError } from '@/lib/mutations';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { cn } from '@inflect/ui/lib/cn';
import { formatDate } from '@inflect/ui/lib/format-date';

import { AuditPicker, useAuditChoice } from './_components/AuditPicker';
import { DATASETS_ENDPOINT, chooseHref, datasetHref, datasetsHref, pollWhileRunning, statusVariant, useDatasetWords } from './_components/dataset-ui';

interface DatasetPage {
    datasets: DatasetView[];
    nextCursor: string | null;
}

export function DatasetsClient({ tenantSlug, mayImport, initialAuditId }: { tenantSlug: string; mayImport: boolean; initialAuditId?: string }) {
    const words = useDatasetWords();
    const { t } = words;
    const ta = useTranslations('audits');
    const push = useGuardedPush();

    const { audits, auditId, audit, error: auditsError, choose } = useAuditChoice(initialAuditId, (id) => datasetsHref(tenantSlug, id));

    const query = useTenantSWR<DatasetPage>(auditId ? `${DATASETS_ENDPOINT}?auditId=${encodeURIComponent(auditId)}` : null, {
        refreshInterval: (latest) => pollWhileRunning(latest?.datasets ?? []),
        dedupingInterval: 0,
    });
    const [cursors, setCursors] = useState<{ auditId: string; cursor: string } | null>(null);
    const older = useTenantSWR<DatasetPage>(
        cursors && cursors.auditId === auditId ? `${DATASETS_ENDPOINT}?auditId=${encodeURIComponent(auditId)}&cursor=${encodeURIComponent(cursors.cursor)}` : null,
    );
    // The page before this answer is another audit's until its own has come.
    const first = query.data?.datasets;
    const rows = useMemo(() => {
        const all = [...(first ?? []), ...(cursors?.auditId === auditId ? (older.data?.datasets ?? []) : [])].filter((row) => row.auditId === auditId);
        return [...new Map(all.map((row) => [row.id, row])).values()];
    }, [first, older.data, cursors, auditId]);
    const readingAnother = first !== undefined && first.length > 0 && first[0]!.auditId !== auditId;

    const columns = useMemo(
        () =>
            createColumns<DatasetView>([
                {
                    id: 'name',
                    header: t('list.name'),
                    accessorFn: (d) => d.label,
                    cell: ({ row }) => <TableTitleCell href={datasetHref(tenantSlug, row.original.id)}>{row.original.label}</TableTitleCell>,
                },
                {
                    id: 'kind',
                    header: t('list.kind'),
                    accessorFn: (d) => words.kind(d.datasetKind),
                    cell: ({ getValue }) => <span className="text-content-muted">{getValue() as string}</span>,
                },
                {
                    id: 'period',
                    header: t('list.period'),
                    accessorFn: (d) => d.periodStart ?? d.periodEnd,
                    cell: ({ row: { original: d } }) => (
                        <span className="text-content-muted">
                            {d.periodStart ? `${words.day(d.periodStart)} – ${words.day(d.periodEnd)}` : t('list.onDay', { day: words.day(d.periodEnd) })}
                        </span>
                    ),
                },
                {
                    id: 'rows',
                    header: t('list.rows'),
                    accessorFn: (d) => (d.status === 'COMPLETE' ? d.rowsTotal : -1),
                    cell: ({ row: { original: d } }) => (
                        <span className="tabular-nums text-content-muted">
                            {d.status === 'COMPLETE' ? words.number(d.rowsTotal) : '—'}
                            {d.status === 'COMPLETE' && d.linesRemovedAt && <span className="block text-xs">{t('list.rowsRemoved')}</span>}
                        </span>
                    ),
                },
                {
                    id: 'status',
                    header: t('list.status'),
                    accessorFn: (d) => d.status,
                    cell: ({ row: { original: d } }) => (
                        <>
                            <StatusBadge variant={statusVariant(d.status)}>{words.status(d.status)}</StatusBadge>
                            {d.requestReopened && <span className="block text-xs text-content-muted">{t('reopened.short')}</span>}
                            {d.waiting?.quietHours && d.waiting.until && <span className="block text-xs text-content-muted">{t('list.goesOnAt', { time: words.clock(d.waiting.until) })}</span>}
                        </>
                    ),
                },
                {
                    id: 'by',
                    header: t('detail.started'),
                    accessorFn: (d) => d.createdBy.name ?? '',
                    cell: ({ row: { original: d } }) => <span className="text-content-muted">{d.createdBy.name ?? t('someone')}</span>,
                },
                {
                    id: 'at',
                    header: t('list.at'),
                    accessorFn: (d) => d.createdAt,
                    cell: ({ row: { original: d } }) => <span className="whitespace-nowrap text-content-muted">{formatDate(d.createdAt)}</span>,
                },
            ]),
        [t, words, tenantSlug],
    );
    const getRowId = useCallback((d: DatasetView) => d.id, []);
    const onRowClick = useCallback((row: { original: DatasetView }) => push(datasetHref(tenantSlug, row.original.id)), [push, tenantSlug]);

    const closed = audit !== undefined && isAuditReadOnly(audit.status);
    const importButton = mayImport && auditId && audit && !closed && (
        <Link href={chooseHref(tenantSlug, auditId)} className={cn(buttonVariants({ variant: 'primary', size: 'sm' }), 'gap-tight')} id="client-data-import">
            <Upload className="size-4 shrink-0" aria-hidden="true" />
            {t('importAction')}
        </Link>
    );
    const noAudits = audits !== undefined && audits.length === 0;
    const loadError = auditsError ?? query.error;
    const nextCursor = cursors?.auditId === auditId && older.data ? older.data.nextCursor : (query.data?.nextCursor ?? null);

    return (
        <EntityListPage<DatasetView>
            header={{
                back: { smart: true },
                breadcrumbs: [
                    { label: ta('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                    { label: ta('crumb.audits'), href: `/t/${tenantSlug}/audits` },
                    { label: t('title') },
                ],
                title: t('title'),
                description: t('description'),
                actions: importButton || undefined,
            }}
            banner={
                noAudits ? undefined : (
                    <div className="space-y-default">
                        <AuditPicker audits={audits} auditId={auditId} onChoose={choose} />
                        {closed && mayImport && (
                            <InlineNotice variant="info" id="client-data-closed">
                                {t('list.closed')}
                            </InlineNotice>
                        )}
                    </div>
                )
            }
            table={{
                'data-testid': 'client-data-table',
                data: rows,
                columns,
                getRowId,
                onRowClick,
                selectionEnabled: false,
                loading: (!audits && !auditsError) || query.isLoading || readingAnother,
                error: loadError ? extractMutationError(loadError, t('loadFailed')) : undefined,
                resourceName: (plural) => (plural ? t('list.resourcePlural') : t('list.resourceSingular')),
                emptyState: noAudits ? (
                    <EmptyState icon={Database} title={t('list.noAuditsTitle')} description={t('list.noAuditsDesc')} primaryAction={{ label: t('list.toAudits'), href: `/t/${tenantSlug}/audits` }} />
                ) : (
                    <EmptyState icon={Database} title={t('list.emptyTitle')} description={mayImport && !closed ? t('list.emptyDesc') : t('list.emptyDescRead')} />
                ),
            }}
            tableFooter={
                nextCursor && rows.length > 0 ? (
                    <div className="flex justify-center py-default">
                        <Button variant="secondary" size="sm" loading={older.isLoading} onClick={() => setCursors({ auditId: auditId!, cursor: nextCursor })} id="client-data-older">
                            {t('list.more')}
                        </Button>
                    </div>
                ) : undefined
            }
        />
    );
}
