'use client';

/**
 * An employer's declarations, the latest month first (Inflect Business P24).
 * What each says of people and money is on the declaration itself. The
 * employer and the filters live in the URL.
 */
import { useCallback, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns, useColumnsDropdown } from '@/components/ui/table';
import type { DeclarationsPage, DeclarationSummary } from '@/app-layer/usecases/erp/hr/declarations/views';
import type { PayrollBook } from '@/app-layer/usecases/erp/hr/payroll/setup';
import {
    DECLARATION_OUTCOME_VARIANT, DECLARATION_STATUS_VARIANT, declarationKindOf, declarationListPath, declarationPath, dueStateOf, employerDetailPath,
} from '@/lib/erp/declarations/declarations-ui';
import type { HrPage } from '@/lib/erp/hr/wire';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { formatMonthYear } from '@inflect/ui/lib/format-date';
import { DeadlineCell } from '../DeadlineCell';
import { PayrollNav } from '../payroll/PayrollNav';
import { useHrList, useHrT } from '../use-hr-ui';
import { BookChoice } from './BookChoice';
import { EmployerModal, type EmployerDetail } from './EmployerModal';
import { buildDeclarationFilters, DECLARATION_FILTER_KEYS } from './filter-defs';
import { PrepareDeclarationModal } from './PrepareDeclarationModal';

interface Props {
    books: readonly PayrollBook[];
    initialBookId: string | null;
    initialFilters: Record<string, string>;
    /** The first page as the server read it; null where there is no employer. */
    initial: { readonly path: string; readonly page: DeclarationsPage } | null;
    today: string;
}

export function DeclarationsClient(props: Props) {
    const t = useHrT();
    const tGroup = useTranslations('common.filterGroups');
    const filters = useMemo(() => buildDeclarationFilters(t, (k) => tGroup(k as Parameters<typeof tGroup>[0]), props.today.slice(0, 7)), [t, tGroup, props.today]);
    const filterCtx = useFilterContext(filters, [...DECLARATION_FILTER_KEYS], { serverFilters: props.initialFilters });
    const [bookId, setBookId] = useState(props.initialBookId);
    return (
        <FilterProvider value={filterCtx}>
            {bookId === null ? (
                <EntityListPage<DeclarationSummary>
                    header={{ title: t('erp.declarations.title'), description: t('erp.declarations.description'), back: { smart: true } }}
                    body={<EmptyState title={t('erp.payroll.book.missingTitle')} description={t('erp.payroll.book.missingDesc')} />}
                />
            ) : (
                <DeclarationsList {...props} bookId={bookId} onBook={setBookId} filters={filters} />
            )}
        </FilterProvider>
    );
}

function DeclarationsList({
    books, bookId, onBook, filters, initial, today,
}: Props & { bookId: string; onBook: (bookId: string) => void; filters: ReturnType<typeof buildDeclarationFilters> }) {
    const t = useHrT();
    const push = useGuardedPush();
    const tenantHref = useTenantHref();
    const { state } = useFilters();
    const kind = state.kind?.[0] ?? null;
    const month = state.month?.[0] ?? null;
    const path = declarationListPath(bookId, { kind, month });
    const first = useMemo(() => (initial ? { path: initial.path, page: initial.page as unknown as HrPage<DeclarationSummary> } : undefined), [initial]);
    const list = useHrList<DeclarationSummary>(path, first);
    const { data: page, mutate } = useTenantSWR<DeclarationsPage>(path, { keepPreviousData: false, ...(initial?.path === path ? { fallbackData: initial.page } : {}) });
    const { data: employer, mutate: rereadEmployer } = useTenantSWR<EmployerDetail>(employerDetailPath(bookId), { keepPreviousData: false });
    const [preparing, setPreparing] = useState(false);
    const [editingEmployer, setEditingEmployer] = useState(false);
    const filtered = Boolean(kind || month);
    const mayPrepare = Boolean(page?.can.prepare);
    const open = useCallback((id: string) => push(tenantHref(declarationPath(id))), [push, tenantHref]);

    const { setColumnVisibility, columnVisibility, orderColumns, dropdown } = useColumnsDropdown({
        storageKey: 'inflect:col-vis:erp-hr-declarations',
        columns: [
            { id: 'month', label: t('erp.declarations.col.month'), alwaysVisible: true },
            { id: 'status', label: t('erp.declarations.col.status') },
            { id: 'due', label: t('erp.declarations.col.due') },
            { id: 'prepared', label: t('erp.declarations.col.preparedBy') },
        ],
    });
    const columns = useMemo(
        () =>
            orderColumns(
                createColumns<DeclarationSummary>([
                    {
                        id: 'month',
                        header: t('erp.declarations.col.month'),
                        accessorFn: (d) => d.periodLabel,
                        cell: ({ row }) => (
                            <span className="flex flex-col">
                                <span className="font-medium text-content-default">{formatMonthYear(`${row.original.periodLabel}-01`)}</span>
                                <span className="text-xs tabular-nums text-content-muted">
                                    {t('erp.declarations.kindAndNumber', { kind: t(`erp.declarations.kind.${row.original.declarationKind}`), no: row.original.sequence })}
                                </span>
                            </span>
                        ),
                    },
                    {
                        id: 'status',
                        header: t('erp.declarations.col.status'),
                        accessorFn: (d) => d.outcome ?? d.status,
                        cell: ({ row: { original: d } }) => (
                            <span className="inline-flex flex-wrap items-center gap-tight">
                                <StatusBadge variant={DECLARATION_STATUS_VARIANT[d.status]} size="sm">
                                    {t(`erp.declarations.status.${d.status}`)}
                                </StatusBadge>
                                {d.outcome ? (
                                    <StatusBadge variant={DECLARATION_OUTCOME_VARIANT[d.outcome]} size="sm">
                                        {t(`erp.declarations.outcome.${d.outcome}`)}
                                    </StatusBadge>
                                ) : d.numbered ? (
                                    <StatusBadge variant="info" size="sm">
                                        {t('erp.declarations.numbered')}
                                    </StatusBadge>
                                ) : null}
                                {d.status === 'DRAFT' && d.blockerCount > 0 && (
                                    <StatusBadge variant="error" size="sm">
                                        {t('erp.declarations.blockers', { count: d.blockerCount })}
                                    </StatusBadge>
                                )}
                            </span>
                        ),
                    },
                    {
                        id: 'due',
                        header: t('erp.declarations.col.due'),
                        accessorFn: (d) => d.dueOn,
                        cell: ({ row }) => <DeadlineCell dueOn={row.original.dueOn} state={dueStateOf(row.original, today)} />,
                    },
                    {
                        id: 'prepared',
                        header: t('erp.declarations.col.preparedBy'),
                        accessorFn: (d) => d.preparedBy ?? '',
                        cell: ({ row }) => <span className="text-content-muted">{row.original.preparedBy ?? t('erp.payroll.common.unknownPerson')}</span>,
                    },
                ]),
            ),
        [t, orderColumns, today],
    );

    const employerMissing = employer !== undefined && employer.activityRow === null;
    return (
        <EntityListPage<DeclarationSummary>
            header={{
                title: t('erp.declarations.title'),
                description: t('erp.declarations.description'),
                back: { smart: true },
                actions: mayPrepare ? (
                    <Button variant="primary" icon={<Plus />} onClick={() => setPreparing(true)} id="erp-declaration-new">
                        {t('erp.declarations.new')}
                    </Button>
                ) : undefined,
            }}
            kpis={
                <div className="space-y-default">
                    <PayrollNav current="declarations" bookId={bookId} />
                    <BookChoice books={books} bookId={bookId} onChange={onBook} />
                </div>
            }
            banner={
                list.failed || employer ? (
                    <div className="space-y-tight">
                        {list.failed && (
                            <InlineNotice variant="error" id="erp-declarations-error">
                                {t('erp.hr.common.loadFailed')}
                            </InlineNotice>
                        )}
                        {employerMissing && (
                            <InlineNotice variant="warning" id="erp-declarations-employer-missing" title={t('erp.declarations.employer.noRow')}>
                                <p>{t(mayPrepare ? 'erp.declarations.employer.missing' : 'erp.declarations.employer.missingAsk')}</p>
                            </InlineNotice>
                        )}
                        {employer && (
                            <div className="flex flex-wrap items-center gap-tight text-sm text-content-muted">
                                {employer.activityRow !== null && <span id="erp-declarations-employer-row">{t('erp.declarations.employer.current', { row: employer.activityRow })}</span>}
                                {mayPrepare && (
                                    <Button variant="secondary" size="sm" onClick={() => setEditingEmployer(true)} id="erp-declarations-employer-edit">
                                        {t(employer.activityRow === null ? 'erp.declarations.employer.enter' : 'erp.declarations.employer.change')}
                                    </Button>
                                )}
                            </div>
                        )}
                    </div>
                ) : undefined
            }
            filters={{ defs: filters, toolbarActions: dropdown }}
            table={{
                data: list.rows,
                columns,
                loading: list.loading,
                getRowId: (d) => d.id,
                selectionEnabled: false,
                onRowClick: (row) => open(row.original.id),
                columnVisibility,
                onColumnVisibilityChange: setColumnVisibility,
                'data-testid': 'erp-declarations-table',
                resourceName: (plural) => t(plural ? 'erp.declarations.resourcePlural' : 'erp.declarations.resourceSingular'),
                emptyState: (
                    <EmptyState
                        title={t(filtered ? 'erp.declarations.empty.matchingTitle' : 'erp.declarations.empty.title')}
                        description={t(filtered ? 'erp.declarations.empty.matchingDesc' : 'erp.declarations.empty.desc')}
                    />
                ),
            }}
            tableFooter={
                list.hasMore ? (
                    <div className="flex flex-col items-center gap-tight pt-default">
                        <Button variant="secondary" size="sm" onClick={list.loadMore} disabled={list.loadingMore} loading={list.loadingMore} id="erp-declarations-more">
                            {t('erp.hr.common.loadMore')}
                        </Button>
                        {list.moreFailed && (
                            <p className="text-xs text-content-error" role="alert">
                                {t('erp.hr.common.loadMoreFailed')}
                            </p>
                        )}
                    </div>
                ) : undefined
            }
        >
            {preparing && (
                <PrepareDeclarationModal
                    bookId={bookId}
                    today={today}
                    initialKind={declarationKindOf(kind)}
                    initialMonth={month}
                    onClose={() => setPreparing(false)}
                    onReread={() => void mutate()}
                    onPrepared={open}
                />
            )}
            {editingEmployer && employer && (
                <EmployerModal
                    detail={employer}
                    onClose={() => setEditingEmployer(false)}
                    onReread={() => void rereadEmployer()}
                    onDone={() => {
                        setEditingEmployer(false);
                        void rereadEmployer();
                    }}
                />
            )}
        </EntityListPage>
    );
}
