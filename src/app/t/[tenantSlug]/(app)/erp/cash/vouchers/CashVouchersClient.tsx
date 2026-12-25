'use client';

/**
 * The cash vouchers of a book (Inflect Business P21), newest first: money put
 * into a cash box or taken out of it. A voucher is prepared by one person and
 * decided by another, and nothing changes in the box until it is approved.
 */
import { useCallback, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { createColumns } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate } from '@inflect/ui/lib/format-date';
import { bankAmountText } from '@/lib/erp/bank-ui';
import {
    CASH_VOUCHER_STATUS_VARIANT,
    cashBoxesPath,
    cashVouchersPath,
    writeOpenCashRecord,
    type CashBookOption,
    type CashBoxWire,
    type CashPage,
    type CashVoucherRow,
} from '@/lib/erp/cash-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useBankList, useBankMemberName } from '../../bank/use-bank-work';
import { CashNav } from '../CashNav';
import { CASH_VOUCHER_FILTER_KEYS, buildCashVoucherFilters, type CashVoucherFilterOptions } from './filter-defs';
import { VoucherModal } from './VoucherModal';
import { VoucherSheet } from './VoucherSheet';

interface Props {
    books: CashBookOption[];
    initialBookId: string | null;
    initialBoxes: CashBoxWire[];
    initial: CashPage<CashVoucherRow> | null;
    initialPath: string | null;
    serverFilters: Record<string, string>;
    initialVoucherId: string | null;
}

function useFilterDefs(options: CashVoucherFilterOptions) {
    const tModules = useTranslations('modules');
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(
        () => buildCashVoucherFilters((k, v) => tModules(k, v as never), (k) => tGroup(k as Parameters<typeof tGroup>[0]), options),
        [tModules, tGroup, options],
    );
}

export function CashVouchersClient(props: Props) {
    const { books, initialBoxes, serverFilters } = props;
    const seedDefs = useFilterDefs(useMemo(() => ({ books, boxes: initialBoxes }), [books, initialBoxes]));
    const filterCtx = useFilterContext(seedDefs, [...CASH_VOUCHER_FILTER_KEYS], { serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <VouchersInner {...props} />
        </FilterProvider>
    );
}

function VouchersInner({ books, initialBookId, initialBoxes, initial, initialPath, initialVoucherId }: Props) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const { state, hasActive, search } = useFilters();
    const bookId = state.book?.[0] ?? initialBookId;
    const book = books.find((b) => b.id === bookId) ?? null;
    const nameOf = useBankMemberName(t('erp.cash.common.someone'));

    const boxesRead = useTenantSWR<{ items: CashBoxWire[] }>(bookId ? cashBoxesPath(bookId, true) : null);
    const boxes = useMemo(() => boxesRead.data?.items ?? (bookId === initialBookId ? initialBoxes : []), [boxesRead.data, bookId, initialBookId, initialBoxes]);
    const filterDefs = useFilterDefs(useMemo(() => ({ books, boxes }), [books, boxes]));

    const filter = { cashBoxId: boxes.find((b) => b.id === state.box?.[0])?.id, status: state.status?.[0] };
    const path = bookId ? cashVouchersPath(bookId, filter) : null;
    const list = useBankList<CashVoucherRow>(path, (cursor) => cashVouchersPath(bookId as string, filter, cursor), { path: initialPath, page: initial });

    const [openId, setOpenId] = useState<string | null>(initialVoucherId);
    const [adding, setAdding] = useState(false);
    const open = useCallback((id: string | null) => {
        setOpenId(id);
        writeOpenCashRecord('voucher', id);
    }, []);
    function changed() {
        list.reload();
        void boxesRead.mutate();
    }

    const term = search.trim().toLowerCase();
    const rows = useMemo(() => {
        if (!term) return list.items;
        return list.items.filter((v) =>
            [v.number, v.memo, v.documentRef, v.cashBoxLabel, v.counterAccountCode, v.counterAccountLabel, v.amount].some((text) => String(text ?? '').toLowerCase().includes(term)),
        );
    }, [list.items, term]);

    const columns = useMemo(
        () =>
            createColumns<CashVoucherRow>([
                {
                    id: 'number',
                    header: t('erp.cash.vouchers.colNumber'),
                    accessorFn: (r) => r.number,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-emphasis">{row.original.number}</span>,
                },
                {
                    id: 'day',
                    header: t('erp.cash.common.day'),
                    accessorFn: (r) => r.day,
                    cell: ({ row }) => <span className="whitespace-nowrap">{formatDate(row.original.day)}</span>,
                },
                {
                    id: 'box',
                    header: t('erp.cash.common.box'),
                    accessorFn: (r) => r.cashBoxLabel,
                    cell: ({ row }) => <span className="whitespace-normal break-words text-content-default">{row.original.cashBoxLabel}</span>,
                },
                {
                    id: 'kind',
                    header: t('erp.cash.vouchers.kind'),
                    accessorFn: (r) => r.kind,
                    cell: ({ row }) => <span className="whitespace-nowrap">{t(`erp.cash.vouchers.kindOf.${row.original.kind}`)}</span>,
                },
                {
                    id: 'amount',
                    header: t('erp.cash.vouchers.amount'),
                    accessorFn: (r) => r.amount,
                    enableSorting: false,
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{bankAmountText(row.original.amount, row.original.currency, locale)}</span>,
                },
                {
                    id: 'memo',
                    header: t('erp.cash.vouchers.memo'),
                    accessorFn: (r) => r.memo,
                    cell: ({ row }) => <span className="line-clamp-2 max-w-[16rem] whitespace-normal break-words text-content-muted">{row.original.memo}</span>,
                },
                {
                    id: 'status',
                    header: t('erp.cash.common.status'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={CASH_VOUCHER_STATUS_VARIANT[row.original.status]} size="sm">
                            {t(`erp.cash.vouchers.status.${row.original.status}`)}
                        </StatusBadge>
                    ),
                },
            ]),
        [t, locale],
    );

    const takesVouchers = boxes.filter((b) => b.can.recordVoucher);
    const empty = !bookId
        ? { title: t('erp.cash.common.noBooks'), description: t('erp.cash.common.noBooksDesc') }
        : hasActive || term
          ? { title: t('erp.cash.vouchers.emptyMatchingTitle'), description: t('erp.cash.common.emptyMatchingDesc') }
          : { title: t('erp.cash.vouchers.emptyTitle'), description: t(boxes.length === 0 ? 'erp.cash.common.needBoxFirst' : 'erp.cash.vouchers.emptyDesc') };

    return (
        <EntityListPage<CashVoucherRow>
            header={{
                title: t('erp.cash.vouchers.title'),
                description: t('erp.cash.vouchers.description'),
                back: { smart: true },
                actions:
                    book?.canPrepare && takesVouchers.length > 0 ? (
                        <Button variant="primary" icon={<Plus />} onClick={() => setAdding(true)} id="erp-cash-voucher-new">
                            {t('erp.cash.vouchers.add')}
                        </Button>
                    ) : undefined,
            }}
            kpis={<CashNav current="vouchers" bookId={bookId} />}
            banner={
                list.failed ? (
                    <InlineNotice variant="error" id="erp-cash-vouchers-error">
                        {t('erp.cash.vouchers.loadFailed')}
                    </InlineNotice>
                ) : undefined
            }
            filters={{ defs: filterDefs, searchId: 'erp-cash-vouchers-search', searchPlaceholder: t('erp.cash.vouchers.searchPlaceholder') }}
            table={{
                data: rows,
                columns,
                loading: list.loading,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                onRowClick: (row) => open(row.original.id),
                'data-testid': 'erp-cash-vouchers-table',
                resourceName: (plural) => t(plural ? 'erp.cash.vouchers.resourcePlural' : 'erp.cash.vouchers.resourceSingular'),
                emptyState: <EmptyState icon={BulletList} title={empty.title} description={empty.description} />,
            }}
            tableFooter={
                list.hasMore ? (
                    <div className="flex justify-center pt-default">
                        <Button variant="secondary" onClick={() => void list.showMore()} loading={list.loadingMore} disabled={list.loadingMore} id="erp-cash-vouchers-more">
                            {t('erp.cash.common.showMore')}
                        </Button>
                    </div>
                ) : undefined
            }
        >
            {openId && <VoucherSheet key={openId} voucherId={openId} nameOf={nameOf} onClose={() => open(null)} onChanged={changed} />}
            {book && (
                <VoucherModal
                    bookId={book.id}
                    today={book.today}
                    boxes={takesVouchers}
                    preferredBoxId={filter.cashBoxId ?? null}
                    open={adding}
                    onClose={() => setAdding(false)}
                    onDone={(id) => {
                        setAdding(false);
                        changed();
                        open(id);
                    }}
                />
            )}
        </EntityListPage>
    );
}
