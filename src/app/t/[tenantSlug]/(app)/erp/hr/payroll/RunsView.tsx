'use client';

/** The pay runs of one employer (Inflect Business P23): who is on them and what they come to is on the run itself, never on this list. */
import { useCallback, useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { FilterToolbar } from '@/components/filters/FilterToolbar';
import { ListPageShell } from '@/components/layout/ListPageShell';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns, DataTable, useColumnsDropdown } from '@/components/ui/table';
import type { PayRunList, PayRunSummary } from '@/app-layer/usecases/erp/hr/payroll/run-views';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { formatDate, formatMonthYear } from '@inflect/ui/lib/format-date';
import { useHrList, useHrT } from '../use-hr-ui';
import type { buildPayRunFilters } from './filter-defs';
import { PAY_RUN_STATUS_VARIANT, payRunListPath, PAYROLL_PATH } from './payroll-ui';
import { PreparePayRunModal } from './PreparePayRunModal';

export function RunsView({ bookId, filters, today }: { bookId: string; filters: ReturnType<typeof buildPayRunFilters>; today: string }) {
    const t = useHrT();
    const push = useGuardedPush();
    const tenantHref = useTenantHref();
    const { state } = useFilters();
    const path = payRunListPath(bookId, { status: state.status?.[0], period: state.period?.[0] });
    const list = useHrList<PayRunSummary>(path);
    const { data: page, mutate } = useTenantSWR<PayRunList>(path, { keepPreviousData: false });
    const [preparing, setPreparing] = useState(false);
    const filtered = Boolean(state.status?.length || state.period?.length);
    const open = useCallback((runId: string) => push(tenantHref(`${PAYROLL_PATH}/${runId}`)), [push, tenantHref]);
    const { setColumnVisibility, columnVisibility, orderColumns, dropdown } = useColumnsDropdown({
        storageKey: 'inflect:col-vis:erp-hr-pay-runs',
        columns: [
            { id: 'month', label: t('erp.payroll.col.month'), alwaysVisible: true },
            { id: 'status', label: t('erp.payroll.col.status') },
            { id: 'payment', label: t('erp.payroll.col.paymentOn') },
            { id: 'prepared', label: t('erp.payroll.col.preparedBy') },
            { id: 'decided', label: t('erp.payroll.col.decidedBy') },
        ],
    });
    const columns = useMemo(
        () =>
            orderColumns(
                createColumns<PayRunSummary>([
                    {
                        id: 'month',
                        header: t('erp.payroll.col.month'),
                        accessorFn: (r) => r.periodCode,
                        cell: ({ row }) => (
                            <span className="flex flex-col">
                                <span className="font-medium text-content-default">{formatMonthYear(`${row.original.periodCode}-01`)}</span>
                                <span className="text-xs tabular-nums text-content-muted">
                                    {t(`erp.payroll.kind.${row.original.runKind}`)} {row.original.runNumber}
                                </span>
                            </span>
                        ),
                    },
                    {
                        id: 'status',
                        header: t('erp.payroll.col.status'),
                        accessorFn: (r) => r.status,
                        cell: ({ row }) => (
                            <span className="inline-flex flex-wrap items-center gap-tight">
                                <StatusBadge variant={PAY_RUN_STATUS_VARIANT[row.original.status]} size="sm">
                                    {t(`erp.payroll.status.${row.original.status}`)}
                                </StatusBadge>
                                {row.original.posted && (
                                    <StatusBadge variant="neutral" size="sm">
                                        {t('erp.payroll.run.posted')}
                                    </StatusBadge>
                                )}
                            </span>
                        ),
                    },
                    {
                        id: 'payment',
                        header: t('erp.payroll.col.paymentOn'),
                        accessorFn: (r) => r.paymentOn,
                        cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.paymentOn)}</span>,
                    },
                    {
                        id: 'prepared',
                        header: t('erp.payroll.col.preparedBy'),
                        accessorFn: (r) => r.preparedByName ?? '',
                        cell: ({ row }) => <span className="text-content-muted">{row.original.preparedByName ?? t('erp.payroll.common.unknownPerson')}</span>,
                    },
                    {
                        id: 'decided',
                        header: t('erp.payroll.col.decidedBy'),
                        accessorFn: (r) => r.decidedByName ?? '',
                        cell: ({ row }) => <span className="text-content-muted">{row.original.decidedByName ?? t('erp.hr.common.notYet')}</span>,
                    },
                ]),
            ),
        [t, orderColumns],
    );
    return (
        <>
            <ListPageShell.Filters className="space-y-default">
                <FilterToolbar
                    filters={filters}
                    actions={
                        <>
                            {dropdown}
                            {page?.can.prepare && (
                                <Button variant="primary" icon={<Plus />} onClick={() => setPreparing(true)} id="erp-payroll-prepare-open">
                                    {t('erp.payroll.prepare.open')}
                                </Button>
                            )}
                        </>
                    }
                />
                {list.failed && (
                    <InlineNotice variant="error" id="erp-payroll-list-error">
                        {t('erp.hr.common.loadFailed')}
                    </InlineNotice>
                )}
            </ListPageShell.Filters>
            <ListPageShell.Body>
                <DataTable<PayRunSummary>
                    fillBody
                    data={list.rows}
                    loading={list.loading}
                    columns={columns}
                    getRowId={(r) => r.id}
                    onRowClick={(row) => open(row.original.id)}
                    selectionEnabled={false}
                    columnVisibility={columnVisibility}
                    onColumnVisibilityChange={setColumnVisibility}
                    data-testid="erp-payroll-runs-table"
                    resourceName={(plural) => t(plural ? 'erp.payroll.resourcePlural' : 'erp.payroll.resourceSingular')}
                    emptyState={
                        <EmptyState
                            title={t(filtered ? 'erp.payroll.empty.matchingTitle' : 'erp.payroll.empty.title')}
                            description={t(filtered ? 'erp.payroll.empty.matchingDesc' : 'erp.payroll.empty.desc')}
                        />
                    }
                />
                {list.hasMore && (
                    <div className="flex flex-col items-center gap-tight pt-3">
                        <Button variant="secondary" size="sm" onClick={list.loadMore} disabled={list.loadingMore} loading={list.loadingMore} id="erp-payroll-runs-more">
                            {t('erp.hr.common.loadMore')}
                        </Button>
                        {list.moreFailed && (
                            <p className="text-xs text-content-error" role="alert">
                                {t('erp.hr.common.loadMoreFailed')}
                            </p>
                        )}
                    </div>
                )}
            </ListPageShell.Body>
            {preparing && (
                <PreparePayRunModal bookId={bookId} today={today} onClose={() => setPreparing(false)} onReread={() => void mutate()} onPrepared={open} />
            )}
        </>
    );
}
