'use client';

/**
 * The cash boxes of a book (Inflect Business P21): what the books say each
 * holds, who keeps it and what still waits on it. A box opens beside the
 * list, with its vouchers and counts one step away.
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
import { MoneyBills2 } from '@inflect/ui/components/ui/icons/glyphs/money-bills2';
import { bankAmountText } from '@/lib/erp/bank-ui';
import { CASH_BOX_STATUS_VARIANT, cashAccountName, cashBoxesPath, writeOpenCashRecord, type CashBookOption, type CashBoxWire } from '@/lib/erp/cash-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useBankMemberName } from '../../bank/use-bank-work';
import { CashNav } from '../CashNav';
import { BoxSheet } from './BoxSheet';
import { CASH_BOX_FILTER_KEYS, buildCashBoxFilters } from './filter-defs';
import { OpenCashBoxModal } from './OpenCashBoxModal';

interface BoxList {
    items: CashBoxWire[];
}

interface Props {
    books: CashBookOption[];
    initialBookId: string | null;
    initial: BoxList | null;
    initialPath: string | null;
    serverFilters: Record<string, string>;
    initialCashBoxId: string | null;
}

export function CashBoxesClient(props: Props) {
    const { books, serverFilters } = props;
    const tModules = useTranslations('modules');
    const tGroup = useTranslations('common.filterGroups');
    const filterDefs = useMemo(
        () => buildCashBoxFilters((k, v) => tModules(k, v as never), (k) => tGroup(k as Parameters<typeof tGroup>[0]), { books }),
        [tModules, tGroup, books],
    );
    const filterCtx = useFilterContext(filterDefs, [...CASH_BOX_FILTER_KEYS], { serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <BoxesInner {...props} filterDefs={filterDefs} />
        </FilterProvider>
    );
}

function BoxesInner({ books, initialBookId, initial, initialPath, initialCashBoxId, filterDefs }: Props & { filterDefs: ReturnType<typeof buildCashBoxFilters> }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const { state, hasActive, search } = useFilters();
    const bookId = state.book?.[0] ?? initialBookId;
    const book = books.find((b) => b.id === bookId) ?? null;
    const path = bookId ? cashBoxesPath(bookId, state.closed?.[0] === 'true') : null;
    const read = useTenantSWR<BoxList>(path, { fallbackData: path !== null && path === initialPath && initial ? initial : undefined });
    const nameOf = useBankMemberName(t('erp.cash.common.someone'));

    const [openId, setOpenId] = useState<string | null>(initialCashBoxId);
    const [adding, setAdding] = useState(false);
    const open = useCallback((id: string | null) => {
        setOpenId(id);
        writeOpenCashRecord('cashBox', id);
    }, []);

    const items = read.data?.items;
    const term = search.trim().toLowerCase();
    const rows = useMemo(() => {
        const all = items ?? [];
        if (!term) return all;
        return all.filter((b) => [b.label, b.ledgerAccountCode, b.ledgerAccountLabel, nameOf(b.custodianUserId)].some((v) => (v ?? '').toLowerCase().includes(term)));
    }, [items, term, nameOf]);

    const columns = useMemo(
        () =>
            createColumns<CashBoxWire>([
                {
                    id: 'label',
                    header: t('erp.cash.boxes.colLabel'),
                    accessorFn: (r) => r.label,
                    cell: ({ row }) => <span className="whitespace-normal break-words text-content-emphasis">{row.original.label}</span>,
                },
                {
                    id: 'balance',
                    header: t('erp.cash.boxes.colBalance'),
                    accessorFn: (r) => r.balance,
                    enableSorting: false,
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{bankAmountText(row.original.balance, row.original.currency, locale)}</span>,
                },
                {
                    id: 'custodian',
                    header: t('erp.cash.boxes.colCustodian'),
                    accessorFn: (r) => nameOf(r.custodianUserId),
                    cell: ({ row }) => <span className="whitespace-normal break-words text-content-default">{nameOf(row.original.custodianUserId)}</span>,
                },
                {
                    id: 'account',
                    header: t('erp.cash.boxes.colAccount'),
                    accessorFn: (r) => r.ledgerAccountCode,
                    cell: ({ row }) => (
                        <span className="whitespace-normal break-words text-content-muted">
                            {cashAccountName(row.original.ledgerAccountCode, row.original.ledgerAccountLabel)}
                        </span>
                    ),
                },
                {
                    id: 'waiting',
                    header: t('erp.cash.boxes.colWaiting'),
                    accessorFn: (r) => r.vouchersWaiting,
                    cell: ({ row }) => {
                        const { vouchersWaiting, openCountId } = row.original;
                        if (vouchersWaiting === 0 && !openCountId) return <span className="text-content-muted">—</span>;
                        return (
                            <span className="flex flex-col text-content-default">
                                {vouchersWaiting > 0 && <span className="whitespace-nowrap">{t('erp.cash.boxes.vouchersWaiting', { count: vouchersWaiting })}</span>}
                                {openCountId && <span className="whitespace-nowrap">{t('erp.cash.boxes.countWaiting')}</span>}
                            </span>
                        );
                    },
                },
                {
                    id: 'status',
                    header: t('erp.cash.boxes.colStatus'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={CASH_BOX_STATUS_VARIANT[row.original.status]} size="sm">
                            {t(`erp.cash.boxes.status.${row.original.status}`)}
                        </StatusBadge>
                    ),
                },
            ]),
        [t, locale, nameOf],
    );

    const empty = !bookId
        ? { title: t('erp.cash.common.noBooks'), description: t('erp.cash.common.noBooksDesc') }
        : hasActive || term
          ? { title: t('erp.cash.boxes.emptyMatchingTitle'), description: t('erp.cash.common.emptyMatchingDesc') }
          : { title: t('erp.cash.boxes.emptyTitle'), description: t('erp.cash.boxes.emptyDesc') };

    return (
        <EntityListPage<CashBoxWire>
            header={{
                title: t('erp.cash.boxes.title'),
                description: t('erp.cash.boxes.description'),
                back: { smart: true },
                actions: book?.canPrepare ? (
                    <Button variant="primary" icon={<Plus />} onClick={() => setAdding(true)} id="erp-cash-box-new">
                        {t('erp.cash.boxes.add')}
                    </Button>
                ) : undefined,
            }}
            kpis={<CashNav current="boxes" bookId={bookId} />}
            banner={
                read.error ? (
                    <InlineNotice variant="error" id="erp-cash-boxes-error">
                        {t('erp.cash.boxes.loadFailed')}
                    </InlineNotice>
                ) : undefined
            }
            filters={{ defs: filterDefs, searchId: 'erp-cash-boxes-search', searchPlaceholder: t('erp.cash.boxes.searchPlaceholder') }}
            table={{
                data: rows,
                columns,
                loading: read.isLoading && !read.data,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                onRowClick: (row) => open(row.original.id),
                'data-testid': 'erp-cash-boxes-table',
                resourceName: (plural) => t(plural ? 'erp.cash.boxes.resourcePlural' : 'erp.cash.boxes.resourceSingular'),
                emptyState: <EmptyState icon={MoneyBills2} title={empty.title} description={empty.description} />,
            }}
        >
            {openId && (
                <BoxSheet
                    key={openId}
                    cashBoxId={openId}
                    mayPrepareIn={(id) => books.find((b) => b.id === id)?.canPrepare ?? false}
                    nameOf={nameOf}
                    onClose={() => open(null)}
                    onChanged={() => void read.mutate()}
                />
            )}
            {bookId && (
                <OpenCashBoxModal
                    bookId={bookId}
                    takenLedgerAccountIds={(items ?? []).filter((b) => b.status === 'ACTIVE').map((b) => b.ledgerAccountId)}
                    open={adding}
                    onClose={() => setAdding(false)}
                    onDone={(id) => {
                        setAdding(false);
                        void read.mutate();
                        open(id);
                    }}
                />
            )}
        </EntityListPage>
    );
}
