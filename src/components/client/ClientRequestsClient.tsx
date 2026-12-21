'use client';

/**
 * A CLIENT'S EVIDENCE REQUESTS (Infleqt Audit 3b, #6237; 4Ua, #6444).
 *
 * Every request the Client sees, grouped by audit in folding sections, each
 * row "number - title" with the description beneath it (owner decisions
 * 100-102). Accepted requests are out of the way until "Show accepted" is on.
 * A manager switches between the company's requests ("Team requests", the
 * default) and those asked of them ("My requests"); the same switch moves the
 * dashboard above the list, so there is one (decisions 90, 103). A contributor
 * sees only what is asked of them, so has no switch.
 *
 * The rows come from `/api/t/:slug/client/requests`, which already holds the
 * Client to its scope.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { CalendarClock, ClipboardList, ListChecks } from 'lucide-react';

import { EntityListPage } from '@/components/layout/EntityListPage';
import { ClientEmailSettings } from './ClientEmailSettings';
import { ClientDashboard } from './ClientDashboard';
import type { ClientDashboard as ClientDashboardData } from '@/app-layer/usecases/client-dashboard';
import type { MyDay } from '@/app-layer/usecases/evidence-request-my-day';
import { MyDayRail, MyDaySummary } from '@/components/evidence-requests/MyDayPanel';
import { ExportExcelButton } from '@/components/evidence-requests/ExportExcelButton';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { formatDate } from '@inflect/ui/lib/format-date';
import { apiErrorMessage } from '@/lib/api-error';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import {
    RequestGroups,
    RequestListSwitchControls,
    FirmFieldsLine,
    RequestTitleCell,
    RequestViewTabs,
    groupRequestsByAudit,
    useRequestListSwitches,
    type RequestListView,
} from '@/components/evidence-requests/RequestGroups';
import {
    CLIENT_REQUEST_FILTER_KEYS,
    filterClientRequests,
    listExportQuery,
    type ClientRequestFilterState,
} from '@/lib/audit-evidence-requests/list-filter';

import {
    CLIENT_REQUEST_STATUSES,
    CLIENT_STATUS_VARIANT,
    clientApi,
    type ClientRequestRow,
} from './client-request-types';

/**
 * The list's narrowing is shared with the Excel export (4Un), so the file
 * holds exactly the requests on screen. Re-exported for tests.
 */
export { CLIENT_REQUEST_FILTER_KEYS, filterClientRequests };
type FilterState = ClientRequestFilterState;

export function ClientRequestsClient({
    tenantSlug,
    dashboard,
    myDay,
}: {
    tenantSlug: string;
    dashboard?: ClientDashboardData;
    /** The Client's My Day (4Ud), read on the server. */
    myDay?: MyDay;
}) {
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
                myDay={myDay}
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
    myDay,
    rows: allRows,
    truncated,
    loading,
    error,
    filters,
}: {
    tenantSlug: string;
    dashboard?: ClientDashboardData;
    myDay?: MyDay;
    rows: ClientRequestRow[];
    truncated: boolean;
    loading: boolean;
    error: string | null;
    filters: ReturnType<ReturnType<typeof createTypedFilterDefs>>['filters'];
}) {
    const tList = useTranslations('clientRequests');
    const push = useGuardedPush();
    const { state, search } = useFilters();
    const { switches, setShowFinished, setShowDetails, viewHref } = useRequestListSwitches('TEAM');
    // A contributor reads only what is asked of them; the switch is a manager's.
    const canChooseView = dashboard?.canChooseView ?? false;
    const view: RequestListView = canChooseView ? switches.view : 'TEAM';
    const rows = useMemo(
        () => filterClientRequests(allRows, state as FilterState, search, { view, showFinished: switches.showFinished }),
        [allRows, state, search, view, switches.showFinished],
    );
    const groups = useMemo(() => groupRequestsByAudit(rows), [rows]);
    const showDetails = switches.showDetails;
    const rowHref = useCallback(
        (r: ClientRequestRow) => `/t/${encodeURIComponent(tenantSlug)}/client/requests/${encodeURIComponent(r.id)}`,
        [tenantSlug],
    );
    const myDayHref = useCallback(
        (id: string) => `/t/${encodeURIComponent(tenantSlug)}/client/requests/${encodeURIComponent(id)}`,
        [tenantSlug],
    );

    const columns = useMemo(
        () =>
            createColumns<ClientRequestRow>([
                {
                    id: 'request',
                    header: tList('colRequest'),
                    accessorFn: (r) => r.number,
                    cell: ({ row }) => (
                        <RequestTitleCell
                            href={rowHref(row.original)}
                            label={row.original.label}
                            title={row.original.title}
                            description={row.original.description}
                            showDetails={showDetails}
                            detailsExtra={<FirmFieldsLine fields={row.original.firmFields} />}
                        />
                    ),
                },
                {
                    id: 'status',
                    // Fixed, so every audit's table lines up under the one before it.
                    minSize: 140,
                    maxSize: 140,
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
                    minSize: 210,
                    maxSize: 210,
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
                    minSize: 150,
                    maxSize: 150,
                    header: tList('colAskedOf'),
                    accessorFn: (r) => (r.askedOfMe ? 1 : 0),
                    cell: ({ row }) => (
                        <span className="text-content-muted">{row.original.askedOfMe ? tList('askedOfMe') : tList('askedOfColleague')}</span>
                    ),
                },
            ]),
        [tList, rowHref, showDetails],
    );

    return (
        <EntityListPage<ClientRequestRow>
            header={{
                title: tList('title'),
                description: truncated ? tList('truncated') : tList('about'),
                actions: (
                    <div className="flex flex-wrap gap-tight">
                        {/* The requests on screen, with their details (4Un, decision 158). */}
                        {allRows.length > 0 && (
                            <ExportExcelButton
                                id="client-requests-export-xlsx"
                                disabled={rows.length === 0}
                                href={clientApi(
                                    tenantSlug,
                                    `/export?${listExportQuery(CLIENT_REQUEST_FILTER_KEYS, {
                                        state: state as FilterState,
                                        search,
                                        view,
                                        showFinished: switches.showFinished,
                                    })}`,
                                )}
                            />
                        )}
                        <ClientEmailSettings tenantSlug={tenantSlug} />
                    </div>
                ),
            }}
            kpis={
                canChooseView || dashboard || myDay ? (
                    <div className="space-y-section">
                        {canChooseView && <RequestViewTabs idPrefix="client-requests" view={view} viewHref={viewHref} />}
                        {/* Below xl, what is due first: My Day's line before the dashboard. */}
                        {myDay && <MyDaySummary idPrefix="client-requests" myDay={myDay} hrefOf={myDayHref} />}
                        {dashboard && <ClientDashboard tenantSlug={tenantSlug} data={dashboard} />}
                    </div>
                ) : undefined
            }
            aside={myDay ? <MyDayRail idPrefix="client-requests" myDay={myDay} hrefOf={myDayHref} /> : undefined}
            filters={{
                defs: filters,
                searchId: 'client-requests-search',
                searchPlaceholder: tList('searchPlaceholder'),
                toolbarActions: (
                    <RequestListSwitchControls
                        idPrefix="client-requests"
                        switches={switches}
                        finishedLabel={tList('showAccepted')}
                        onShowFinished={setShowFinished}
                        onShowDetails={setShowDetails}
                    />
                ),
            }}
            body={
                <RequestGroups<ClientRequestRow>
                    id="client-requests-table"
                    groups={groups}
                    columns={columns}
                    rowHref={rowHref}
                    onNavigate={push}
                    loading={loading && allRows.length === 0}
                    error={error ?? undefined}
                    resourceName={(plural) => (plural ? tList('resourcePlural') : tList('resourceSingular'))}
                    emptyState={<EmptyState title={tList('emptyTitle')} description={tList('emptyDesc')} />}
                />
            }
        />
    );
}
