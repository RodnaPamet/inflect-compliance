'use client';

/**
 * THE AUDITOR AGENT'S WORKPAPERS (#6034).
 *
 * Every workpaper the auditor agent wrote, newest first: what procedure it ran,
 * over which period, what it concluded and how many exceptions it found. A row
 * opens the workpaper's page. Read-only: a workpaper is written once, by the
 * agent's run, and nothing here changes one.
 *
 * Who reads it: `audits.manage` or `audits.workpaper_view` — OWNER, ADMIN and
 * (owner decision 2026-11-29) AUDITOR, who reads workpapers for reliance review.
 */
import { useCallback, useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';

import { useWorkpaperLabels } from '@/components/audits/workpaper-labels';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { createColumns } from '@/components/ui/table';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { BadgeCheck } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { extractMutationError } from '@/lib/mutations';

/** The tenant-relative endpoint. One data path — the page has no SSR twin. */
export const WORKPAPERS_ENDPOINT = '/audits/workpapers';

/** One workpaper, as `GET /api/t/:slug/audits/workpapers` lists it. */
export interface WorkpaperRow {
    id: string;
    procedureId: string;
    catalogueVersion: number;
    periodLabel: string;
    populationCount: number;
    sampleSize: number | null;
    exceptionCount: number;
    conclusion: string;
    conclusionBasis: string;
    auditorAgentId: string;
    reviewedAt: string | null;
    createdAt: string;
    _count?: { findingLinks: number };
}

export interface WorkpaperListPayload {
    rows: WorkpaperRow[];
    truncated: boolean;
    cap: number;
}

/** A conclusion's badge tone. An unknown conclusion reads neutral. */
export function conclusionVariant(conclusion: string): StatusBadgeVariant {
    if (conclusion === 'PASS') return 'success';
    if (conclusion === 'FAIL') return 'error';
    return 'warning';
}

export function WorkpapersClient(props: { tenantSlug: string }) {
    // No filter definitions: the search narrows by procedure, period or conclusion.
    const filterCtx = useFilterContext([], []);
    return (
        <FilterProvider value={filterCtx}>
            <WorkpapersInner {...props} />
        </FilterProvider>
    );
}

function WorkpapersInner({ tenantSlug }: { tenantSlug: string }) {
    const t = useTranslations('audits');
    const labels = useWorkpaperLabels();
    const guardedPush = useGuardedPush();
    const { search } = useFilters();

    const query = useTenantSWR<WorkpaperListPayload>(WORKPAPERS_ENDPOINT);
    const allRows = useMemo(() => query.data?.rows ?? [], [query.data]);
    const truncated = query.data?.truncated ?? false;

    const needle = search.trim().toLowerCase();
    const rows = useMemo(
        () =>
            needle
                ? allRows.filter((r) =>
                      `${r.procedureId} ${labels.procedure(r.procedureId)} ${r.periodLabel} ${labels.conclusion(r.conclusion, r.conclusionBasis)}`
                          .toLowerCase()
                          .includes(needle),
                  )
                : allRows,
        [allRows, needle, labels],
    );

    const columns = useMemo(
        () =>
            createColumns<WorkpaperRow>([
                {
                    id: 'procedure',
                    header: t('workpaperReviews.colProcedure'),
                    accessorFn: (r) => r.procedureId,
                    cell: ({ row }) => (
                        <span className="text-content-default" data-testid={`workpaper-row-${row.original.id}`}>
                            {labels.procedure(row.original.procedureId)}
                        </span>
                    ),
                },
                {
                    id: 'period',
                    header: t('workpaperReviews.colPeriod'),
                    accessorFn: (r) => r.periodLabel,
                    cell: ({ row }) => <span className="text-content-muted">{row.original.periodLabel}</span>,
                },
                {
                    id: 'conclusion',
                    header: t('workpaperReviews.colConclusion'),
                    accessorFn: (r) => r.conclusion,
                    cell: ({ row }) => (
                        <StatusBadge variant={conclusionVariant(row.original.conclusion)}>
                            {labels.conclusion(row.original.conclusion, row.original.conclusionBasis)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'exceptions',
                    header: t('workpapers.colExceptions'),
                    accessorFn: (r) => r.exceptionCount,
                    cell: ({ row }) => <span className="text-content-muted">{row.original.exceptionCount}</span>,
                },
                {
                    id: 'population',
                    header: t('workpapers.colPopulation'),
                    accessorFn: (r) => r.populationCount,
                    cell: ({ row }) => (
                        <span className="text-content-muted">
                            {row.original.sampleSize === null
                                ? row.original.populationCount
                                : t('workpapers.sampledOf', {
                                      sample: row.original.sampleSize,
                                      population: row.original.populationCount,
                                  })}
                        </span>
                    ),
                },
                {
                    id: 'findings',
                    header: t('workpapers.colFindings'),
                    accessorFn: (r) => r._count?.findingLinks ?? 0,
                    cell: ({ row }) => <span className="text-content-muted">{row.original._count?.findingLinks ?? 0}</span>,
                },
                {
                    id: 'createdAt',
                    header: t('workpapers.colWritten'),
                    accessorFn: (r) => r.createdAt,
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.createdAt)}</span>
                    ),
                },
                {
                    id: 'reviewedAt',
                    header: t('workpapers.colReviewed'),
                    accessorFn: (r) => r.reviewedAt ?? '',
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap text-content-muted">
                            {row.original.reviewedAt ? formatDate(row.original.reviewedAt) : t('workpapers.notReviewed')}
                        </span>
                    ),
                },
            ]),
        [t, labels],
    );

    const getRowId = useCallback((r: WorkpaperRow) => r.id, []);
    const onRowClick = useCallback(
        (row: { original: WorkpaperRow }) => guardedPush(`/t/${tenantSlug}/audits/workpapers/${row.original.id}`),
        [guardedPush, tenantSlug],
    );

    const loadError = query.error ? extractMutationError(query.error, t('workpapers.loadFailed')) : undefined;

    return (
        <EntityListPage<WorkpaperRow>
            header={{
                back: { smart: true },
                breadcrumbs: [
                    { label: t('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                    { label: t('crumb.audits'), href: `/t/${tenantSlug}/audits` },
                    { label: t('workpapers.crumb') },
                ],
                title: t('workpapers.title'),
                count: t('workpapers.count', { total: allRows.length }),
            }}
            filters={{
                defs: [],
                searchId: 'workpapers-search',
                searchPlaceholder: t('workpapers.searchPlaceholder'),
            }}
            banner={
                <div className="space-y-default">
                    <InlineNotice variant="info" data-testid="workpapers-about">
                        {t('workpapers.about')}
                    </InlineNotice>
                    {truncated && (
                        <InlineNotice variant="warning" data-testid="workpapers-truncated">
                            {t('workpapers.truncated', { shown: allRows.length })}
                        </InlineNotice>
                    )}
                </div>
            }
            table={{
                'data-testid': 'workpapers-table',
                data: rows,
                columns,
                getRowId,
                onRowClick,
                selectionEnabled: false,
                loading: query.isLoading,
                error: loadError,
                resourceName: (plural) => (plural ? t('workpapers.resourcePlural') : t('workpapers.resourceSingular')),
                emptyState: (
                    <EmptyState
                        icon={BadgeCheck}
                        title={t('workpapers.emptyTitle')}
                        description={t('workpapers.emptyDesc')}
                    />
                ),
            }}
        />
    );
}
