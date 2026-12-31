'use client';

/**
 * Every supplier bill of a book: what it is, what it is for and what it still
 * waits for. A row opens the bill's own page, where it is checked, approved
 * and posted; "Bill" uploads the file of a new one.
 */
import { useCallback, useMemo, useState } from 'react';
import Link from 'next/link';
import { useLocale } from 'next-intl';
import { Plus } from 'lucide-react';
import { BoxArchive } from '@inflect/ui/components/ui/icons/glyphs/box-archive';
import { formatDate } from '@inflect/ui/lib/format-date';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { OverflowAction, PrimaryAction } from '@/components/layout/PageActions';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { BILL_STATUS_VARIANT, billListPath, type BillStatus, type BillWire } from '@/lib/erp/bills-ui';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { LoadMoreFooter } from '../_shared/LoadMoreFooter';
import type { ErpPage } from '../_shared/stock-types';
import { useErpList } from '../_shared/use-erp-list';
import { useErpT } from '../_shared/use-erp-ui';
import { salesMoneyText } from '../sales-orders/sales-orders-ui';
import { CaptureBillModal } from './CaptureBillModal';
import { ERP_BILL_FILTER_KEYS, type FilterOption } from './filter-defs';
import { useBillFilterDefs } from './use-filter-defs';

interface Props {
    books: FilterOption[];
    defaultBookId: string;
    suppliers: FilterOption[];
    /** There are more suppliers than the filter lists. */
    suppliersCut: boolean;
    initial: ErpPage<BillWire>;
    initialPath: string;
    initialFilters: Record<string, string>;
    canManage: boolean;
    today: string;
}

export function BillsClient(props: Props) {
    const defs = useBillFilterDefs(props.books, props.suppliers, props.suppliersCut);
    const filters = useFilterContext(defs, [...ERP_BILL_FILTER_KEYS], { serverFilters: props.initialFilters });
    return (
        <FilterProvider value={filters}>
            <BillsInner {...props} defs={defs} />
        </FilterProvider>
    );
}

function BillsInner({ books, defaultBookId, initial, initialPath, canManage, today, defs }: Props & { defs: ReturnType<typeof useBillFilterDefs> }) {
    const t = useErpT();
    const locale = useLocale();
    const push = useGuardedPush();
    const href = useTenantHref();
    const toast = useToast();
    const { state, hasActive } = useFilters();
    const [capturing, setCapturing] = useState(false);

    const bookId = books.find((b) => b.id === state.book?.[0])?.id ?? defaultBookId;
    const status = state.status?.[0];
    const supplierId = state.supplier?.[0];
    const pageAfter = useCallback((cursor: string) => billListPath({ bookId, status, supplierId }, cursor), [bookId, status, supplierId]);
    const list = useErpList<BillWire>(billListPath({ bookId, status, supplierId }), pageAfter, { path: initialPath, page: initial });

    const columns = useMemo(
        () =>
            createColumns<BillWire>([
                {
                    id: 'number',
                    header: t('erp.bills.col.number'),
                    accessorFn: (r) => r.billNumber ?? '',
                    cell: ({ row }) => (
                        <span className={row.original.billNumber ? 'font-medium text-content-default' : 'text-content-muted'}>
                            {row.original.billNumber ?? t('erp.bills.notReviewed')}
                        </span>
                    ),
                },
                {
                    id: 'supplier',
                    header: t('erp.bills.col.supplier'),
                    accessorFn: (r) => r.supplier?.legalName ?? '',
                    cell: ({ row }) => <span className="text-content-default">{row.original.supplier?.legalName ?? '—'}</span>,
                },
                {
                    id: 'day',
                    header: t('erp.bills.col.day'),
                    accessorFn: (r) => r.documentDay ?? '',
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{row.original.documentDay ? formatDate(row.original.documentDay) : '—'}</span>,
                },
                {
                    id: 'due',
                    header: t('erp.bills.col.due'),
                    accessorFn: (r) => r.dueDay ?? '',
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{row.original.dueDay ? formatDate(row.original.dueDay) : '—'}</span>,
                },
                {
                    id: 'total',
                    header: t('erp.bills.col.total'),
                    accessorFn: (r) => r.grossMinor ?? 0,
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap tabular-nums text-content-default">
                            {row.original.grossMinor !== null && row.original.currency ? salesMoneyText(row.original.grossMinor, row.original.currency, locale) : '—'}
                        </span>
                    ),
                },
                {
                    id: 'status',
                    header: t('erp.bills.col.status'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <span className="flex flex-wrap items-center gap-tight">
                            <StatusBadge variant={BILL_STATUS_VARIANT[row.original.status as BillStatus]} size="sm">
                                {t(`erp.bills.status.${row.original.status}`)}
                            </StatusBadge>
                            {row.original.needsProtocol && (
                                <StatusBadge variant="warning" size="sm">
                                    {t('erp.bills.needsProtocol')}
                                </StatusBadge>
                            )}
                        </span>
                    ),
                },
                {
                    id: 'posted',
                    header: t('erp.bills.col.posted'),
                    accessorFn: (r) => (r.journalId ? 1 : 0),
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap text-content-muted">
                            {row.original.status === 'APPROVED' ? t(row.original.journalId ? 'erp.bills.posted' : 'erp.bills.notPosted') : '—'}
                        </span>
                    ),
                },
            ]),
        [t, locale],
    );

    const protocolsHref = href(`/erp/bills/protocols${state.book?.[0] ? `?book=${bookId}` : ''}`);
    return (
        <EntityListPage<BillWire>
            header={{
                back: { smart: true },
                title: t('erp.bills.title'),
                description: t('erp.bills.description'),
                actions: (
                    <>
                        <OverflowAction label={t('erp.bills.protocols.title')} href={protocolsHref}>
                            <Link href={protocolsHref} className={buttonVariants({ variant: 'secondary' })} id="erp-bills-protocols">
                                {t('erp.bills.protocols.title')}
                            </Link>
                        </OverflowAction>
                        {canManage && (
                            <PrimaryAction>
                                <Button variant="primary" icon={<Plus />} onClick={() => setCapturing(true)} id="erp-bill-new">
                                    {t('erp.bills.bill')}
                                </Button>
                            </PrimaryAction>
                        )}
                    </>
                ),
            }}
            filters={{ defs }}
            banner={
                list.failed ? (
                    <InlineNotice variant="error" id="erp-bills-error">
                        {t('erp.bills.loadFailed')}
                    </InlineNotice>
                ) : undefined
            }
            table={{
                data: list.rows,
                columns,
                loading: list.loading,
                getRowId: (r) => r.id,
                onRowClick: (row) => push(href(`/erp/bills/${row.original.id}`)),
                selectionEnabled: false,
                'data-testid': 'erp-bills-table',
                resourceName: (plural) => t(plural ? 'erp.bills.many' : 'erp.bills.one'),
                emptyState: (
                    <EmptyState
                        size="sm"
                        icon={BoxArchive}
                        variant={hasActive ? 'no-results' : 'no-records'}
                        title={t(hasActive ? 'erp.bills.nothingFound' : 'erp.bills.emptyTitle')}
                        description={t(hasActive ? 'erp.bills.nothingFoundDescription' : 'erp.bills.emptyDescription')}
                    />
                ),
            }}
            tableFooter={<LoadMoreFooter list={list} id="erp-bills-more" />}
        >
            {capturing && (
                <CaptureBillModal
                    bookId={bookId}
                    today={today}
                    onClose={() => setCapturing(false)}
                    onDone={(billId, sameFile) => {
                        setCapturing(false);
                        if (sameFile) toast.info(t('erp.bills.capture.sameFile'));
                        push(href(`/erp/bills/${billId}`));
                    }}
                />
            )}
        </EntityListPage>
    );
}
