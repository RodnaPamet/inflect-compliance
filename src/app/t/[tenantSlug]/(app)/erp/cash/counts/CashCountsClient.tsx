'use client';

/**
 * The cash counts of a book (Inflect Business P21), newest first: what was in
 * a box against what the books said it held. The person who keeps a box never
 * counts it, and a difference is accepted by a third person.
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
    CASH_COUNT_STATUS_VARIANT,
    cashBoxesPath,
    cashCountsPath,
    isBelowZero,
    writeOpenCashRecord,
    type CashBookOption,
    type CashBoxWire,
    type CashPage,
    type CashCountRow,
} from '@/lib/erp/cash-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useBankList, useBankMemberName } from '../../bank/use-bank-work';
import { CashNav } from '../CashNav';
import { CASH_COUNT_FILTER_KEYS, buildCashCountFilters, type CashCountFilterOptions } from './filter-defs';
import { RecordCountModal } from './RecordCountModal';
import { CountSheet } from './CountSheet';

interface Props {
    books: CashBookOption[];
    initialBookId: string | null;
    initialBoxes: CashBoxWire[];
    initial: CashPage<CashCountRow> | null;
    initialPath: string | null;
    serverFilters: Record<string, string>;
    initialCountId: string | null;
}

function useFilterDefs(options: CashCountFilterOptions) {
    const tModules = useTranslations('modules');
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(
        () => buildCashCountFilters((k, v) => tModules(k, v as never), (k) => tGroup(k as Parameters<typeof tGroup>[0]), options),
        [tModules, tGroup, options],
    );
}

export function CashCountsClient(props: Props) {
    const { books, initialBoxes, serverFilters } = props;
    const seedDefs = useFilterDefs(useMemo(() => ({ books, boxes: initialBoxes }), [books, initialBoxes]));
    const filterCtx = useFilterContext(seedDefs, [...CASH_COUNT_FILTER_KEYS], { serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <CountsInner {...props} />
        </FilterProvider>
    );
}

function CountsInner({ books, initialBookId, initialBoxes, initial, initialPath, initialCountId }: Props) {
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
    const path = bookId ? cashCountsPath(bookId, filter) : null;
    const list = useBankList<CashCountRow>(path, (cursor) => cashCountsPath(bookId as string, filter, cursor), { path: initialPath, page: initial });

    const [openId, setOpenId] = useState<string | null>(initialCountId);
    const [adding, setAdding] = useState(false);
    const open = useCallback((id: string | null) => {
        setOpenId(id);
        writeOpenCashRecord('count', id);
    }, []);
    function changed() {
        list.reload();
        void boxesRead.mutate();
    }

    const term = search.trim().toLowerCase();
    const rows = useMemo(() => {
        if (!term) return list.items;
        return list.items.filter((c) => [c.cashBoxLabel, nameOf(c.countedByUserId), c.note, c.counted, c.expected].some((text) => (text ?? '').toLowerCase().includes(term)));
    }, [list.items, term, nameOf]);

    const columns = useMemo(
        () =>
            createColumns<CashCountRow>([
                {
                    id: 'day',
                    header: t('erp.cash.common.day'),
                    accessorFn: (r) => r.day,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-emphasis">{formatDate(row.original.day)}</span>,
                },
                {
                    id: 'box',
                    header: t('erp.cash.common.box'),
                    accessorFn: (r) => r.cashBoxLabel,
                    cell: ({ row }) => <span className="whitespace-normal break-words text-content-default">{row.original.cashBoxLabel}</span>,
                },
                {
                    id: 'expected',
                    header: t('erp.cash.counts.expected'),
                    accessorFn: (r) => r.expected,
                    enableSorting: false,
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{bankAmountText(row.original.expected, row.original.currency, locale)}</span>,
                },
                {
                    id: 'counted',
                    header: t('erp.cash.counts.counted'),
                    accessorFn: (r) => r.counted,
                    enableSorting: false,
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{bankAmountText(row.original.counted, row.original.currency, locale)}</span>,
                },
                {
                    id: 'variance',
                    header: t('erp.cash.counts.variance'),
                    accessorFn: (r) => r.variance,
                    enableSorting: false,
                    cell: ({ row }) =>
                        row.original.hasVariance ? (
                            <span className="flex flex-col">
                                <span className="whitespace-nowrap tabular-nums text-content-emphasis">{bankAmountText(row.original.variance, row.original.currency, locale)}</span>
                                <span className="text-xs text-content-muted">{t(isBelowZero(row.original.variance) ? 'erp.cash.counts.missing' : 'erp.cash.counts.over')}</span>
                            </span>
                        ) : (
                            <span className="text-content-muted">{t('erp.cash.counts.exact')}</span>
                        ),
                },
                {
                    id: 'countedBy',
                    header: t('erp.cash.counts.colCountedBy'),
                    accessorFn: (r) => nameOf(r.countedByUserId),
                    cell: ({ row }) => <span className="whitespace-normal break-words text-content-muted">{nameOf(row.original.countedByUserId)}</span>,
                },
                {
                    id: 'status',
                    header: t('erp.cash.common.status'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={CASH_COUNT_STATUS_VARIANT[row.original.status]} size="sm">
                            {t(`erp.cash.counts.status.${row.original.status}`)}
                        </StatusBadge>
                    ),
                },
            ]),
        [t, locale, nameOf],
    );

    const takesCount = boxes.filter((b) => b.can.count);
    /** A box this person keeps is somebody else's to count; the page says so instead of offering nothing. */
    const keepsAll = Boolean(book?.canPrepare) && takesCount.length === 0 && boxes.some((b) => b.status === 'ACTIVE');
    const empty = !bookId
        ? { title: t('erp.cash.common.noBooks'), description: t('erp.cash.common.noBooksDesc') }
        : hasActive || term
          ? { title: t('erp.cash.counts.emptyMatchingTitle'), description: t('erp.cash.common.emptyMatchingDesc') }
          : { title: t('erp.cash.counts.emptyTitle'), description: t(boxes.length === 0 ? 'erp.cash.common.needBoxFirst' : 'erp.cash.counts.emptyDesc') };

    return (
        <EntityListPage<CashCountRow>
            header={{
                title: t('erp.cash.counts.title'),
                description: t('erp.cash.counts.description'),
                back: { smart: true },
                actions:
                    book?.canPrepare && takesCount.length > 0 ? (
                        <Button variant="primary" icon={<Plus />} onClick={() => setAdding(true)} id="erp-cash-count-new">
                            {t('erp.cash.counts.add')}
                        </Button>
                    ) : undefined,
            }}
            kpis={<CashNav current="counts" bookId={bookId} />}
            banner={
                list.failed ? (
                    <InlineNotice variant="error" id="erp-cash-counts-error">
                        {t('erp.cash.counts.loadFailed')}
                    </InlineNotice>
                ) : keepsAll ? (
                    <InlineNotice variant="info" id="erp-cash-counts-none-offered">
                        {t('erp.cash.counts.noneToCountText')}
                    </InlineNotice>
                ) : undefined
            }
            filters={{ defs: filterDefs, searchId: 'erp-cash-counts-search', searchPlaceholder: t('erp.cash.counts.searchPlaceholder') }}
            table={{
                data: rows,
                columns,
                loading: list.loading,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                onRowClick: (row) => open(row.original.id),
                'data-testid': 'erp-cash-counts-table',
                resourceName: (plural) => t(plural ? 'erp.cash.counts.resourcePlural' : 'erp.cash.counts.resourceSingular'),
                emptyState: <EmptyState icon={BulletList} title={empty.title} description={empty.description} />,
            }}
            tableFooter={
                list.hasMore ? (
                    <div className="flex justify-center pt-default">
                        <Button variant="secondary" onClick={() => void list.showMore()} loading={list.loadingMore} disabled={list.loadingMore} id="erp-cash-counts-more">
                            {t('erp.cash.common.showMore')}
                        </Button>
                    </div>
                ) : undefined
            }
        >
            {openId && <CountSheet key={openId} countId={openId} boxes={boxes} nameOf={nameOf} onClose={() => open(null)} onChanged={changed} />}
            {book && (
                <RecordCountModal
                    bookId={book.id}
                    today={book.today}
                    boxes={takesCount}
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
