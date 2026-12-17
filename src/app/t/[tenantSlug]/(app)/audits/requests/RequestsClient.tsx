'use client';

/**
 * EVIDENCE REQUESTS (#6039).
 *
 * Every request the viewer may see, across audits: what is asked, of whom, its
 * status and due date. A row opens the request. Someone not doing audit
 * fieldwork lands on the requests asked of them ("My requests" in #6039), and
 * can clear that filter to see the rest. Drafts are listed only for people
 * doing fieldwork; the API leaves them out for everyone else.
 *
 * Exporting takes one audit: choose it in the audit filter.
 */
import { useCallback, useMemo } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { EntityListPage } from '@/components/layout/EntityListPage';
import { buttonVariants } from '@/components/ui/button-variants';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { FileContent } from '@inflect/ui/components/ui/icons/glyphs';
import { cn } from '@inflect/ui/lib/cn';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { extractMutationError } from '@/lib/mutations';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useCurrentUserId, useTenantApiUrl } from '@/lib/tenant-context-provider';

import {
    EVIDENCE_REQUESTS_ENDPOINT,
    STATUS_VARIANT,
    personName,
    useRequestStatusLabel,
    type EvidenceRequestListPayload,
    type EvidenceRequestRow,
} from './_components/request-types';
import { REQUEST_FILTER_KEYS, buildRequestFilters } from './filter-defs';
import { NewRequestFromList } from './_components/NewRequestFromList';

/** Narrow rows by the filter state and the search text. Exported for tests. */
export function filterRequests(
    rows: readonly EvidenceRequestRow[],
    state: Partial<Record<(typeof REQUEST_FILTER_KEYS)[number], string[]>>,
    search: string,
    me: string,
): EvidenceRequestRow[] {
    const audits = state.audit ?? [];
    const statuses = state.status ?? [];
    const mine = state.mine?.[0];
    const overdue = (state.overdue ?? []).length > 0;
    const needle = search.trim().toLowerCase();
    return rows.filter(
        (r) =>
            (audits.length === 0 || audits.includes(r.auditId)) &&
            (statuses.length === 0 || statuses.includes(r.status)) &&
            (mine !== 'REQUESTEE' || r.requestees.some((p) => p.id === me)) &&
            (mine !== 'REQUESTER' || r.requesters.some((p) => p.id === me)) &&
            (!overdue || r.overdue) &&
            (!needle || `${r.label} ${r.title} ${r.auditTitle}`.toLowerCase().includes(needle)),
    );
}

export function RequestsClient({
    tenantSlug,
    startOnMine,
    mayImport = false,
}: {
    tenantSlug: string;
    /** Open on "Asked of me": the viewer does no fieldwork and named no filter. */
    startOnMine: boolean;
    /** The viewer does audit fieldwork, so may import requests from a CSV. */
    mayImport?: boolean;
}) {
    const tAudits = useTranslations('audits');
    const tGroup = useTranslations('common.filterGroups');
    const query = useTenantSWR<EvidenceRequestListPayload>(EVIDENCE_REQUESTS_ENDPOINT);
    const rows = useMemo(() => query.data?.requests ?? [], [query.data]);
    const audits = useMemo(() => {
        const seen = new Map<string, string>();
        for (const r of rows) seen.set(r.auditId, r.auditTitle);
        return [...seen].map(([id, title]) => ({ id, title })).sort((a, b) => a.title.localeCompare(b.title));
    }, [rows]);
    const filters = useMemo(
        () =>
            buildRequestFilters(
                (k, v) => tAudits(k as Parameters<typeof tAudits>[0], v as Parameters<typeof tAudits>[1]),
                (k) => tGroup(k as Parameters<typeof tGroup>[0]),
                audits,
            ),
        [tAudits, tGroup, audits],
    );
    const filterCtx = useFilterContext(
        filters,
        [...REQUEST_FILTER_KEYS],
        startOnMine ? { initialState: { mine: ['REQUESTEE'] } } : {},
    );
    return (
        <FilterProvider value={filterCtx}>
            <RequestsInner tenantSlug={tenantSlug} query={query} rows={rows} filters={filters} mayImport={mayImport} />
        </FilterProvider>
    );
}

function RequestsInner({
    tenantSlug,
    query,
    rows: allRows,
    filters,
    mayImport,
}: {
    tenantSlug: string;
    mayImport: boolean;
    query: ReturnType<typeof useTenantSWR<EvidenceRequestListPayload>>;
    rows: EvidenceRequestRow[];
    filters: ReturnType<typeof buildRequestFilters>;
}) {
    const t = useTranslations('audits');
    const statusLabel = useRequestStatusLabel();
    const guardedPush = useGuardedPush();
    const apiUrl = useTenantApiUrl();
    const me = useCurrentUserId();
    const { state, search } = useFilters();

    const rows = useMemo(() => filterRequests(allRows, state, search, me), [allRows, state, search, me]);
    const exportAudit = state.audit?.length === 1 ? state.audit[0] : null;

    const columns = useMemo(
        () =>
            createColumns<EvidenceRequestRow>([
                {
                    id: 'label',
                    header: t('evidenceRequests.colRequest'),
                    accessorFn: (r) => r.number,
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap font-medium text-content-default" data-testid={`request-row-${row.original.id}`}>
                            {row.original.label}
                        </span>
                    ),
                },
                {
                    id: 'title',
                    header: t('evidenceRequests.colTitle'),
                    accessorFn: (r) => r.title,
                    cell: ({ row }) => <span className="text-content-default">{row.original.title}</span>,
                },
                {
                    id: 'audit',
                    header: t('evidenceRequests.colAudit'),
                    accessorFn: (r) => r.auditTitle,
                    cell: ({ row }) => <span className="text-content-muted">{row.original.auditTitle}</span>,
                },
                {
                    id: 'status',
                    header: t('evidenceRequests.colStatus'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={STATUS_VARIANT[row.original.status]}>{statusLabel(row.original.status)}</StatusBadge>
                    ),
                },
                {
                    id: 'due',
                    header: t('evidenceRequests.colDue'),
                    accessorFn: (r) => r.dueDate ?? '',
                    cell: ({ row }) =>
                        row.original.dueDate ? (
                            <span className="whitespace-nowrap text-content-muted">
                                {formatDate(row.original.dueDate)}
                                {row.original.overdue && (
                                    <StatusBadge variant="error" size="sm" className="ml-tight">
                                        {t('evidenceRequests.overdue')}
                                    </StatusBadge>
                                )}
                            </span>
                        ) : (
                            <span className="text-content-subtle">{t('evidenceRequests.noDue')}</span>
                        ),
                },
                {
                    id: 'requestees',
                    header: t('evidenceRequests.colRequestees'),
                    accessorFn: (r) => r.requestees.map((p) => p.name ?? '').join(', '),
                    cell: ({ row }) => (
                        <span className="text-content-muted">
                            {row.original.requestees.length > 0
                                ? row.original.requestees.map((p) => personName(p, t('evidenceRequests.detail.someone'))).join(', ')
                                : t('evidenceRequests.nobody')}
                        </span>
                    ),
                },
                {
                    id: 'evidence',
                    header: t('evidenceRequests.colEvidence'),
                    accessorFn: (r) => r.evidence.length,
                    cell: ({ row }) => <span className="text-content-muted">{row.original.evidence.length}</span>,
                },
            ]),
        [t, statusLabel],
    );

    const getRowId = useCallback((r: EvidenceRequestRow) => r.id, []);
    const onRowClick = useCallback(
        (row: { original: EvidenceRequestRow }) =>
            guardedPush(`/t/${tenantSlug}/audits/requests/${encodeURIComponent(row.original.id)}`),
        [guardedPush, tenantSlug],
    );
    const loadError = query.error ? extractMutationError(query.error, t('evidenceRequests.loadFailed')) : undefined;

    return (
        <EntityListPage<EvidenceRequestRow>
            header={{
                back: { smart: true },
                breadcrumbs: [
                    { label: t('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                    { label: t('crumb.audits'), href: `/t/${tenantSlug}/audits` },
                    { label: t('evidenceRequests.crumb') },
                ],
                title: t('evidenceRequests.title'),
                count: t('evidenceRequests.count', { total: allRows.length }),
                actions:
                    exportAudit || mayImport ? (
                        <div className="flex flex-wrap gap-tight">
                            {/* Somebody doing fieldwork asks for evidence from here
                                too, choosing the audit first (3d). */}
                            {mayImport && <NewRequestFromList tenantSlug={tenantSlug} onSaved={() => void query.mutate()} />}
                            {mayImport && (
                                <Link
                                    href={`/t/${tenantSlug}/audits/requests/import${exportAudit ? `?audit=${encodeURIComponent(exportAudit)}` : ''}`}
                                    className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }))}
                                    id="evidence-requests-import"
                                >
                                    {t('evidenceRequests.importCsv')}
                                </Link>
                            )}
                            {exportAudit && (
                                <a
                                    href={apiUrl(`${EVIDENCE_REQUESTS_ENDPOINT}/export?auditId=${encodeURIComponent(exportAudit)}`)}
                                    className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }))}
                                    id="evidence-requests-export"
                                    download
                                >
                                    {t('evidenceRequests.exportCsv')}
                                </a>
                            )}
                        </div>
                    ) : undefined,
            }}
            filters={{
                defs: filters,
                searchId: 'evidence-requests-search',
                searchPlaceholder: t('evidenceRequests.searchPlaceholder'),
            }}
            banner={
                <div className="space-y-default">
                    <InlineNotice variant="info" data-testid="evidence-requests-about">
                        {t('evidenceRequests.about')}
                        {!exportAudit && allRows.length > 0 && <> {t('evidenceRequests.exportHint')}</>}
                    </InlineNotice>
                    {query.data?.truncated && (
                        <InlineNotice variant="warning" data-testid="evidence-requests-truncated">
                            {t('evidenceRequests.truncated', { shown: allRows.length })}
                        </InlineNotice>
                    )}
                </div>
            }
            table={{
                'data-testid': 'evidence-requests-table',
                data: rows,
                columns,
                getRowId,
                onRowClick,
                selectionEnabled: false,
                loading: query.isLoading,
                error: loadError,
                resourceName: (plural) =>
                    plural ? t('evidenceRequests.resourcePlural') : t('evidenceRequests.resourceSingular'),
                emptyState: (
                    <EmptyState
                        icon={FileContent}
                        title={t('evidenceRequests.emptyTitle')}
                        description={t('evidenceRequests.emptyDesc')}
                    />
                ),
            }}
        />
    );
}

/** The hub's link to this page, for an audit. */
export function requestsHref(tenantSlug: string, auditId?: string): string {
    return `/t/${tenantSlug}/audits/requests${auditId ? `?audit=${encodeURIComponent(auditId)}` : ''}`;
}

