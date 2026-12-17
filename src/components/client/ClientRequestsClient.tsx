'use client';

/**
 * A CLIENT'S EVIDENCE REQUESTS (Infleqt Audit 3b, #6237; owner decision 65):
 * one table of every request the Client sees, soonest due first, filtered by
 * status, audit and "Asked of me". A row opens the request. The rows come from
 * `/api/t/:slug/client/requests`, which already holds the Client to its scope:
 * a manager sees every request out with the company, a contributor those asked
 * of it.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { CalendarClock, ClipboardList, ListChecks, UserRound } from 'lucide-react';

import { EntityListPage } from '@/components/layout/EntityListPage';
import { ClientEmailSettings } from './ClientEmailSettings';
import nextDynamic from 'next/dynamic';
import type { ClientDashboard as ClientDashboardData } from '@/app-layer/usecases/client-dashboard';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { formatDate } from '@inflect/ui/lib/format-date';
import { apiErrorMessage } from '@/lib/api-error';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';

import {
    CLIENT_REQUEST_STATUSES,
    CLIENT_STATUS_VARIANT,
    clientApi,
    type ClientRequestRow,
} from './client-request-types';

// Its own chunk (4c): only a client's home renders it, and as a static import
// its shared primitives regrouped the chunks other routes load first.
const ClientDashboard = nextDynamic(() => import('./ClientDashboard').then((m) => m.ClientDashboard));

export const CLIENT_REQUEST_FILTER_KEYS = ['status', 'audit', 'mine', 'overdue'] as const;
type FilterState = Partial<Record<(typeof CLIENT_REQUEST_FILTER_KEYS)[number], string[]>>;

/** Narrow rows by the filter state and the search text. Exported for tests. */
export function filterClientRequests(rows: readonly ClientRequestRow[], state: FilterState, search: string): ClientRequestRow[] {
    const statuses = state.status ?? [];
    const audits = state.audit ?? [];
    const mine = (state.mine ?? []).length > 0;
    const overdue = (state.overdue ?? []).length > 0;
    const needle = search.trim().toLowerCase();
    return rows.filter(
        (r) =>
            (statuses.length === 0 || statuses.includes(r.status)) &&
            (audits.length === 0 || audits.includes(r.auditId)) &&
            (!mine || r.askedOfMe) &&
            (!overdue || r.overdue) &&
            (!needle || `${r.label} ${r.title} ${r.auditTitle}`.toLowerCase().includes(needle)),
    );
}

export function ClientRequestsClient({ tenantSlug, dashboard }: { tenantSlug: string; dashboard?: ClientDashboardData }) {
    const t = useTranslations('clientRequests');
    const tGroup = useTranslations('common.filterGroups');
    const [rows, setRows] = useState<ClientRequestRow[]>([]);
    const [truncated, setTruncated] = useState(false);
    const [loading, setLoading] = useState(true);
    /** The failed reply's body (or true with none), worded at render so the fetch depends on the URL alone. */
    const [failure, setFailure] = useState<{ body: unknown } | null>(null);

    const load = useCallback(async () => {
        setLoading(true);
        setFailure(null);
        try {
            const res = await fetch(clientApi(tenantSlug));
            const body: unknown = await res.json().catch(() => null);
            if (!res.ok) {
                setFailure({ body });
                return;
            }
            const page = body as { requests: ClientRequestRow[]; truncated: boolean };
            setRows(page.requests);
            setTruncated(page.truncated);
        } catch {
            setFailure({ body: null });
        } finally {
            setLoading(false);
        }
    }, [tenantSlug]);

    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on mount; the reply's setState lands async.
        void load();
    }, [load]);

    const audits = useMemo(() => {
        const seen = new Map<string, string>();
        for (const r of rows) seen.set(r.auditId, r.auditTitle);
        return [...seen].map(([id, title]) => ({ id, title })).sort((a, b) => a.title.localeCompare(b.title));
    }, [rows]);

    const filters = useMemo(
        () =>
            createTypedFilterDefs()({
                status: {
                    label: t('filterStatus'),
                    description: t('filterStatusDesc'),
                    group: tGroup('attributes'),
                    icon: ListChecks,
                    options: optionsFromEnum(Object.fromEntries(CLIENT_REQUEST_STATUSES.map((s) => [s, t(`status.${s}`)]))),
                    multiple: true,
                    resetBehavior: 'clearable',
                },
                audit: {
                    label: t('filterAudit'),
                    description: t('filterAuditDesc'),
                    group: tGroup('attributes'),
                    icon: ClipboardList,
                    options: audits.map((a) => ({ value: a.id, label: a.title })),
                    multiple: true,
                    resetBehavior: 'clearable',
                },
                mine: {
                    label: t('filterMine'),
                    description: t('filterMineDesc'),
                    group: tGroup('attributes'),
                    icon: UserRound,
                    options: optionsFromEnum({ MINE: t('mineOption') }),
                    multiple: false,
                    resetBehavior: 'clearable',
                },
                overdue: {
                    label: t('filterOverdue'),
                    description: t('filterOverdueDesc'),
                    group: tGroup('attributes'),
                    icon: CalendarClock,
                    options: optionsFromEnum({ OVERDUE: t('overdueOption') }),
                    multiple: false,
                    resetBehavior: 'clearable',
                },
            } as const).filters,
        [t, tGroup, audits],
    );
    const filterCtx = useFilterContext(filters, [...CLIENT_REQUEST_FILTER_KEYS]);
    return (
        <FilterProvider value={filterCtx}>
            <ClientRequestsInner
                tenantSlug={tenantSlug}
                dashboard={dashboard}
                rows={rows}
                truncated={truncated}
                loading={loading}
                error={failure ? apiErrorMessage(failure.body, t('loadFailed')) : null}
                filters={filters}
            />
        </FilterProvider>
    );
}

function ClientRequestsInner({
    tenantSlug,
    dashboard,
    rows: allRows,
    truncated,
    loading,
    error,
    filters,
}: {
    tenantSlug: string;
    dashboard?: ClientDashboardData;
    rows: ClientRequestRow[];
    truncated: boolean;
    loading: boolean;
    error: string | null;
    filters: ReturnType<ReturnType<typeof createTypedFilterDefs>>['filters'];
}) {
    const tList = useTranslations('clientRequests');
    const push = useGuardedPush();
    const { state, search } = useFilters();
    const rows = useMemo(() => filterClientRequests(allRows, state as FilterState, search), [allRows, state, search]);

    const columns = useMemo(
        () =>
            createColumns<ClientRequestRow>([
                {
                    id: 'label',
                    header: tList('colRequest'),
                    accessorFn: (r) => r.label,
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap font-medium text-content-default">{row.original.label}</span>
                    ),
                },
                {
                    id: 'title',
                    header: tList('colTitle'),
                    accessorFn: (r) => r.title,
                    cell: ({ row }) => <span className="text-content-default">{row.original.title}</span>,
                },
                {
                    id: 'audit',
                    header: tList('colAudit'),
                    accessorFn: (r) => r.auditTitle,
                    cell: ({ row }) => <span className="text-content-muted">{row.original.auditTitle}</span>,
                },
                {
                    id: 'status',
                    header: tList('colStatus'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={CLIENT_STATUS_VARIANT[row.original.status]}>
                            {tList(`status.${row.original.status}`)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'due',
                    header: tList('colDue'),
                    accessorFn: (r) => r.dueDate ?? '',
                    cell: ({ row }) =>
                        row.original.dueDate ? (
                            <span className="whitespace-nowrap text-content-muted">
                                {formatDate(row.original.dueDate)}
                                {row.original.overdue && (
                                    <StatusBadge variant="error" size="sm" className="ml-tight">
                                        {tList('overdue')}
                                    </StatusBadge>
                                )}
                            </span>
                        ) : (
                            <span className="text-content-subtle">{tList('noDue')}</span>
                        ),
                },
                {
                    id: 'mine',
                    header: tList('colAskedOf'),
                    accessorFn: (r) => (r.askedOfMe ? 1 : 0),
                    cell: ({ row }) => (
                        <span className="text-content-muted">{row.original.askedOfMe ? tList('askedOfMe') : tList('askedOfColleague')}</span>
                    ),
                },
            ]),
        [tList],
    );

    return (
        <EntityListPage<ClientRequestRow>
            header={{
                title: tList('title'),
                count: rows.length,
                description: truncated ? tList('truncated') : tList('about'),
                actions: <ClientEmailSettings tenantSlug={tenantSlug} />,
            }}
            kpis={dashboard ? <ClientDashboard tenantSlug={tenantSlug} data={dashboard} /> : undefined}
            filters={{ defs: filters, searchId: 'client-requests-search', searchPlaceholder: tList('searchPlaceholder') }}
            table={{
                data: rows,
                columns,
                loading: loading && allRows.length === 0,
                error: error ?? undefined,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                onRowClick: (row) =>
                    push(`/t/${encodeURIComponent(tenantSlug)}/client/requests/${encodeURIComponent(row.original.id)}`),
                resourceName: (plural) => (plural ? tList('resourcePlural') : tList('resourceSingular')),
                emptyState: <EmptyState title={tList('emptyTitle')} description={tList('emptyDesc')} />,
                'data-testid': 'client-requests-table',
            }}
        />
    );
}
