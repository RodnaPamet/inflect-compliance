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
 * Client to its scope. The list is read once and narrowed here. A read that
 * stopped at its cap is followed by a second one, narrowed by the audits and
 * statuses on screen, so choosing an audit brings back the rows the first read
 * left out (4UH).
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
    CLIENT_FINISHED_STATUSES,
    CLIENT_REQUEST_FILTER_KEYS,
    filterClientRequests,
    listExportQuery,
    listNarrowing,
    listNarrowingQuery,
    type ClientRequestFilterState,
} from '@/lib/audit-evidence-requests/list-filter';

import {
    CLIENT_REQUEST_STATUSES,
    CLIENT_STATUS_VARIANT,
    clientApi,
    type ClientRequestPage,
    type ClientRequestRow,
} from './client-request-types';

/**
 * The list's narrowing is shared with the Excel export (4Un), so the file
 * holds exactly the requests on screen. Re-exported for tests.
 */
export { CLIENT_REQUEST_FILTER_KEYS, filterClientRequests };
type FilterState = ClientRequestFilterState;

const NO_ROWS: ClientRequestRow[] = [];

/**
 * One address of the list, read again when it changes. The last page read
 * stays while the next one loads; an answer to an address since left is dropped.
 */
function useClientRequestPage(url: string | null): {
    page: ClientRequestPage | null;
    /** The failed reply's body (null with none), worded at render. */
    failure: { body: unknown } | null;
    loading: boolean;
} {
    const [read, setRead] = useState<{ url: string; page: ClientRequestPage | null; failure: { body: unknown } | null } | null>(null);
    useEffect(() => {
        if (url === null) return;
        let left = false;
        const readPage = async () => {
            try {
                const res = await fetch(url);
                const body: unknown = await res.json().catch(() => null);
                return res.ok ? { page: body as ClientRequestPage, failure: null } : { page: null, failure: { body } };
            } catch {
                return { page: null, failure: { body: null } };
            }
        };
        void readPage().then((answer) => {
            if (!left) setRead({ url, ...answer });
        });
        return () => {
            left = true;
        };
    }, [url]);
    const current = url !== null && read?.url === url;
    return { page: read?.page ?? null, failure: current ? read.failure : null, loading: url !== null && !current };
}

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
    const first = useClientRequestPage(clientApi(tenantSlug));

    // A cut read names every audit; otherwise the rows do.
    const audits = useMemo(() => {
        const seen = new Map<string, string>();
        for (const a of first.page?.audits ?? []) seen.set(a.id, a.title);
        for (const r of first.page?.requests ?? []) seen.set(r.auditId, r.auditTitle);
        return [...seen].map(([id, title]) => ({ id, title })).sort((a, b) => a.title.localeCompare(b.title));
    }, [first.page]);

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
    const { switches } = useRequestListSwitches('TEAM');

    // The second read, only for a list the first could not hold whole. With
    // nothing to narrow by it would be the first read again.
    const narrowing = first.page?.truncated
        ? listNarrowingQuery(listNarrowing(filterCtx.state as FilterState, switches.showFinished, CLIENT_FINISHED_STATUSES))
        : '';
    const narrowed = useClientRequestPage(narrowing ? clientApi(tenantSlug, `?${narrowing}`) : null);
    const shown = narrowing ? (narrowed.page ?? first.page) : first.page;
    const failure = first.failure ?? narrowed.failure;
    return (
        <FilterProvider value={filterCtx}>
            <ClientRequestsInner
                tenantSlug={tenantSlug}
                dashboard={dashboard}
                myDay={myDay}
                rows={shown?.requests ?? NO_ROWS}
                hasRequests={(first.page?.requests.length ?? 0) > 0}
                truncated={!narrowed.loading && (shown?.truncated ?? false)}
                loading={first.loading || narrowed.loading}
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
    hasRequests,
    truncated,
    loading,
    error,
    filters,
}: {
    tenantSlug: string;
    dashboard?: ClientDashboardData;
    myDay?: MyDay;
    rows: ClientRequestRow[];
    /** The company has been asked for something, whatever the filters leave. */
    hasRequests: boolean;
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
                        {hasRequests && (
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
                    loading={loading && rows.length === 0}
                    error={error ?? undefined}
                    resourceName={(plural) => (plural ? tList('resourcePlural') : tList('resourceSingular'))}
                    emptyState={<EmptyState title={tList('emptyTitle')} description={tList('emptyDesc')} />}
                />
            }
        />
    );
}
