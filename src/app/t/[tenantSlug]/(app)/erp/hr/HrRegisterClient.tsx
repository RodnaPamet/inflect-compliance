'use client';

/**
 * The employment register (Inflect Business P22.1/P22.2).
 *
 *   Employments         everybody the company employs or employed, with the
 *                       nearest register deadline of each
 *   Register deadlines  the open events, nearest deadline first, each with
 *                       where its record stands
 *
 * No pay, identifier, account or medical fact is on either list, and none is
 * asked for. The view, the filters and the search live in the URL.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { FilterToolbar } from '@/components/filters/FilterToolbar';
import { ListPageShell } from '@/components/layout/ListPageShell';
import { PageHeader } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns, DataTable, useColumnsDropdown } from '@/components/ui/table';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { formatDate } from '@inflect/ui/lib/format-date';
import type { EmploymentEventView, EmploymentRow, HrAccess } from '@/lib/erp/hr/wire';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { DeadlineCell } from './DeadlineCell';
import { EmploymentFormModal } from './EmploymentFormModal';
import { buildHrFilters, HR_FILTER_KEYS, HR_VIEWS, hrListPath, hrViewOf, VIEW_FILTER_KEYS, type HrView } from './filter-defs';
import { EMPLOYMENT_STATUS_VARIANT, latestSubmission, SUBMISSION_STATUS_VARIANT } from './hr-ui';
import { useHrList, useHrT, type HrList } from './use-hr-ui';

interface Props {
    access: HrAccess;
    initialView: HrView;
    initialFilters: Record<string, string>;
}

function useFilterDefs() {
    const t = useHrT();
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(() => buildHrFilters(t, (k) => tGroup(k as Parameters<typeof tGroup>[0])), [t, tGroup]);
}

export function HrRegisterClient(props: Props) {
    const filters = useFilterDefs();
    const filterCtx = useFilterContext(filters, [...HR_FILTER_KEYS], { serverFilters: props.initialFilters });
    return (
        <FilterProvider value={filterCtx}>
            <RegisterInner {...props} />
        </FilterProvider>
    );
}

function writeView(view: HrView): void {
    const url = new URL(window.location.href);
    if (view === 'employments') url.searchParams.delete('view');
    else url.searchParams.set('view', view);
    window.history.replaceState(window.history.state, '', url.toString());
}

function RegisterInner({ access, initialView }: Props) {
    const t = useHrT();
    const tenantHref = useTenantHref();
    const push = useGuardedPush();
    const [view, setView] = useState<HrView>(initialView);
    const [creating, setCreating] = useState(false);
    // The first contract carries its pay, so opening one takes the payroll key too.
    const mayCreate = access.manage && access.payroll;

    useEffect(() => {
        const sync = () => setView(hrViewOf(new URLSearchParams(window.location.search).get('view')));
        window.addEventListener('popstate', sync);
        return () => window.removeEventListener('popstate', sync);
    }, []);

    const openEmployment = useCallback((id: string, tab?: 'register') => push(tenantHref(`/erp/hr/${id}${tab ? `?tab=${tab}` : ''}`)), [push, tenantHref]);

    return (
        <ListPageShell>
            <ListPageShell.Header>
                <PageHeader
                    title={t('erp.hr.title')}
                    description={t('erp.hr.description')}
                    actions={
                        mayCreate ? (
                            <Button variant="primary" icon={<Plus />} onClick={() => setCreating(true)} id="erp-hr-new-open">
                                {t('erp.hr.create.open')}
                            </Button>
                        ) : undefined
                    }
                    data-testid="entity-list-header"
                />
            </ListPageShell.Header>
            <ListPageShell.Filters className="space-y-default">
                <ToggleGroup
                    size="sm"
                    ariaLabel={t('erp.hr.view.label')}
                    selected={view}
                    selectAction={(value) => {
                        const next = hrViewOf(value);
                        writeView(next);
                        setView(next);
                    }}
                    options={HR_VIEWS.map((value) => ({ value, id: `erp-hr-view-${value}`, label: t(`erp.hr.view.${value}`) }))}
                />
                {!access.handoffOpen && (
                    <InlineNotice variant="info" id="erp-hr-handoff-paused">
                        {t('erp.hr.handoffPaused')}
                    </InlineNotice>
                )}
                {access.manage && !access.payroll && (
                    <InlineNotice variant="info" id="erp-hr-create-needs-payroll">
                        {t('erp.hr.create.needsPayroll')}
                    </InlineNotice>
                )}
            </ListPageShell.Filters>
            {view === 'employments' ? <EmploymentsView onOpen={openEmployment} /> : <DeadlinesView onOpen={(id) => openEmployment(id, 'register')} />}
            {creating && (
                <EmploymentFormModal
                    access={access}
                    onClose={() => setCreating(false)}
                    onCreated={(id) => {
                        setCreating(false);
                        push(tenantHref(id ? `/erp/hr/${id}` : '/erp/hr'));
                    }}
                />
            )}
        </ListPageShell>
    );
}

/** The filter bar of a view, offering only the filters that view reads. */
function useViewQuery(view: HrView) {
    const filterDefs = useFilterDefs();
    const { state, search } = useFilters();
    const defs = useMemo(() => filterDefs.filter((f) => VIEW_FILTER_KEYS[view].includes(String(f.key))), [filterDefs, view]);
    const q = view === 'employments' ? search.trim() : '';
    const path = useMemo(
        () => hrListPath(view, { status: state.status?.[0], kind: state.kind?.[0], deadline: state.deadline?.[0], q }),
        [view, state.status, state.kind, state.deadline, q],
    );
    const filtered = Boolean(q) || VIEW_FILTER_KEYS[view].some((key) => (state[key]?.length ?? 0) > 0);
    return { defs, path, filtered };
}

function ListFooter({ list, id }: { list: HrList<unknown>; id: string }) {
    const t = useHrT();
    if (!list.hasMore) return null;
    return (
        <div className="flex flex-col items-center gap-tight pt-3">
            <Button variant="secondary" size="sm" onClick={list.loadMore} disabled={list.loadingMore} loading={list.loadingMore} id={id}>
                {t('erp.hr.common.loadMore')}
            </Button>
            {list.moreFailed && (
                <p className="text-xs text-content-error" role="alert">
                    {t('erp.hr.common.loadMoreFailed')}
                </p>
            )}
        </div>
    );
}

function LoadFailed() {
    const t = useHrT();
    return (
        <InlineNotice variant="error" id="erp-hr-list-error">
            {t('erp.hr.common.loadFailed')}
        </InlineNotice>
    );
}

function PersonCell({ name, number }: { name: string | null; number: string }) {
    const t = useHrT();
    return (
        <span className="flex flex-col">
            <span className="font-medium text-content-default">{name ?? t('erp.hr.common.nameUnknown')}</span>
            <span className="text-xs tabular-nums text-content-muted">{number}</span>
        </span>
    );
}

function EmploymentsView({ onOpen }: { onOpen: (id: string) => void }) {
    const t = useHrT();
    const { defs, path, filtered } = useViewQuery('employments');
    const list = useHrList<EmploymentRow>(path);
    const { setColumnVisibility, columnVisibility, orderColumns, dropdown } = useColumnsDropdown({
        storageKey: 'inflect:col-vis:erp-hr-employments',
        columns: [
            { id: 'person', label: t('erp.hr.col.person'), alwaysVisible: true },
            { id: 'position', label: t('erp.hr.col.position') },
            { id: 'status', label: t('erp.hr.col.status') },
            { id: 'start', label: t('erp.hr.col.start') },
            { id: 'deadline', label: t('erp.hr.col.nextDeadline') },
        ],
    });
    const columns = useMemo(
        () =>
            orderColumns(
                createColumns<EmploymentRow>([
                    {
                        id: 'person',
                        header: t('erp.hr.col.person'),
                        accessorFn: (r) => r.employeeName ?? r.employmentNumber,
                        cell: ({ row }) => <PersonCell name={row.original.employeeName} number={row.original.employmentNumber} />,
                    },
                    {
                        id: 'position',
                        header: t('erp.hr.col.position'),
                        accessorFn: (r) => r.positionTitle ?? '',
                        cell: ({ row }) => <span className="text-content-muted">{row.original.positionTitle ?? t('erp.hr.common.notSet')}</span>,
                    },
                    {
                        id: 'status',
                        header: t('erp.hr.col.status'),
                        accessorFn: (r) => r.status,
                        cell: ({ row }) => (
                            <span className="inline-flex flex-wrap items-center gap-tight">
                                <StatusBadge variant={EMPLOYMENT_STATUS_VARIANT[row.original.status]} size="sm">
                                    {t(`erp.hr.status.${row.original.status}`)}
                                </StatusBadge>
                                {row.original.restricted && (
                                    <StatusBadge variant="neutral" size="sm">
                                        {t('erp.hr.common.restricted')}
                                    </StatusBadge>
                                )}
                            </span>
                        ),
                    },
                    {
                        id: 'start',
                        header: t('erp.hr.col.start'),
                        accessorFn: (r) => r.actualStartOn ?? r.scheduledStartOn,
                        cell: ({ row }) => (
                            <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.actualStartOn ?? row.original.scheduledStartOn)}</span>
                        ),
                    },
                    {
                        id: 'deadline',
                        header: t('erp.hr.col.nextDeadline'),
                        accessorFn: (r) => r.nextDeadline?.dueOn ?? '',
                        cell: ({ row }) => {
                            const next = row.original.nextDeadline;
                            return next ? <DeadlineCell dueOn={next.dueOn} state={next.state} /> : <span className="text-content-muted">{t('erp.hr.common.none')}</span>;
                        },
                    },
                ]),
            ),
        [t, orderColumns],
    );
    return (
        <>
            <ListPageShell.Filters className="space-y-default">
                <FilterToolbar filters={defs} searchId="erp-hr-search" searchPlaceholder={t('erp.hr.searchPlaceholder')} actions={dropdown} />
                {list.failed && <LoadFailed />}
            </ListPageShell.Filters>
            <ListPageShell.Body>
                <DataTable<EmploymentRow>
                    fillBody
                    data={list.rows}
                    loading={list.loading}
                    columns={columns}
                    getRowId={(r) => r.id}
                    onRowClick={(row) => onOpen(row.original.id)}
                    selectionEnabled={false}
                    columnVisibility={columnVisibility}
                    onColumnVisibilityChange={setColumnVisibility}
                    data-testid="erp-hr-employments-table"
                    resourceName={(plural) => t(plural ? 'erp.hr.resourcePlural' : 'erp.hr.resourceSingular')}
                    emptyState={
                        <EmptyState
                            title={t(filtered ? 'erp.hr.empty.matchingTitle' : 'erp.hr.empty.title')}
                            description={t(filtered ? 'erp.hr.empty.matchingDesc' : 'erp.hr.empty.desc')}
                        />
                    }
                />
                <ListFooter list={list} id="erp-hr-employments-more" />
            </ListPageShell.Body>
        </>
    );
}

function DeadlinesView({ onOpen }: { onOpen: (employmentId: string) => void }) {
    const t = useHrT();
    const { defs, path, filtered } = useViewQuery('deadlines');
    const list = useHrList<EmploymentEventView>(path);
    const { setColumnVisibility, columnVisibility, orderColumns, dropdown } = useColumnsDropdown({
        storageKey: 'inflect:col-vis:erp-hr-deadlines',
        columns: [
            { id: 'due', label: t('erp.hr.col.due'), alwaysVisible: true },
            { id: 'person', label: t('erp.hr.col.person') },
            { id: 'kind', label: t('erp.hr.col.event') },
            { id: 'record', label: t('erp.hr.col.record') },
            { id: 'occurred', label: t('erp.hr.col.occurred') },
        ],
    });
    const columns = useMemo(
        () =>
            orderColumns(
                createColumns<EmploymentEventView>([
                    {
                        id: 'due',
                        header: t('erp.hr.col.due'),
                        accessorFn: (r) => r.submitBy,
                        cell: ({ row }) => <DeadlineCell dueOn={row.original.submitBy} state={row.original.deadlineState} />,
                    },
                    {
                        id: 'person',
                        header: t('erp.hr.col.person'),
                        accessorFn: (r) => r.employeeName ?? r.employmentNumber,
                        cell: ({ row }) => <PersonCell name={row.original.employeeName} number={row.original.employmentNumber} />,
                    },
                    {
                        id: 'kind',
                        header: t('erp.hr.col.event'),
                        accessorFn: (r) => r.eventKind,
                        cell: ({ row }) => <span>{t(`erp.hr.eventKind.${row.original.eventKind}`)}</span>,
                    },
                    {
                        id: 'record',
                        header: t('erp.hr.col.record'),
                        accessorFn: (r) => latestSubmission(r)?.status ?? '',
                        cell: ({ row }) => {
                            const latest = latestSubmission(row.original);
                            return latest ? (
                                <StatusBadge variant={SUBMISSION_STATUS_VARIANT[latest.status]} size="sm">
                                    {t(`erp.hr.submissionStatus.${latest.status}`)}
                                </StatusBadge>
                            ) : (
                                <span className="text-content-muted">{t('erp.hr.register.notPrepared')}</span>
                            );
                        },
                    },
                    {
                        id: 'occurred',
                        header: t('erp.hr.col.occurred'),
                        accessorFn: (r) => r.occurredOn,
                        cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.occurredOn)}</span>,
                    },
                ]),
            ),
        [t, orderColumns],
    );
    return (
        <>
            <ListPageShell.Filters className="space-y-default">
                <FilterToolbar filters={defs} actions={dropdown} />
                {list.failed && <LoadFailed />}
            </ListPageShell.Filters>
            <ListPageShell.Body>
                <DataTable<EmploymentEventView>
                    fillBody
                    data={list.rows}
                    loading={list.loading}
                    columns={columns}
                    getRowId={(r) => r.id}
                    onRowClick={(row) => onOpen(row.original.employmentId)}
                    selectionEnabled={false}
                    columnVisibility={columnVisibility}
                    onColumnVisibilityChange={setColumnVisibility}
                    data-testid="erp-hr-deadlines-table"
                    resourceName={(plural) => t(plural ? 'erp.hr.deadlinePlural' : 'erp.hr.deadlineSingular')}
                    emptyState={
                        <EmptyState
                            title={t(filtered ? 'erp.hr.empty.matchingTitle' : 'erp.hr.empty.deadlinesTitle')}
                            description={t(filtered ? 'erp.hr.empty.matchingDesc' : 'erp.hr.empty.deadlinesDesc')}
                        />
                    }
                />
                <ListFooter list={list} id="erp-hr-deadlines-more" />
            </ListPageShell.Body>
        </>
    );
}
