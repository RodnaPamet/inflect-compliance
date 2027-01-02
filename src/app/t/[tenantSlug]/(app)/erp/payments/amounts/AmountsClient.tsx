'use client';

/**
 * The taxes and salaries an ERP book has to pay (Inflect Business P21), each
 * entered by one person and approved by another. A salary reads "Salary
 * payment", names nobody and shows no figure to a reader without access to
 * payroll.
 */
import { useCallback, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Plus, Receipt2 } from '@inflect/ui/components/ui/icons/glyphs';
import { OverflowAction, PrimaryAction } from '@/components/layout/PageActions';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { formatDate } from '@inflect/ui/lib/format-date';
import { bankAmountText } from '@/lib/erp/bank-match-ui';
import {
    OBLIGATION_STATUS_VARIANT,
    obligationsPath,
    stillOwed,
    writeOpenPaymentRecord,
    type AmountForm,
    type ObligationsPage,
    type PaymentBookChoice,
} from '@/lib/erp/payment-master-ui';
import { useBankList, useBankMemberName } from '../../bank/use-bank-work';
import { PaymentsNav } from '../PaymentsNav';
import { AddAmountModal } from './AddAmountModal';
import { AmountSheet } from './AmountSheet';
import { PrepareFromReturnModal } from './PrepareFromReturnModal';
import { buildAmountFilters, AMOUNT_FILTER_KEYS } from './filter-defs';

type Row = ObligationsPage['items'][number];

interface Props {
    books: PaymentBookChoice[];
    /** Whether the reader may name a salary and who is paid it. */
    payroll: boolean;
    initialBookId: string | null;
    initial: ObligationsPage | null;
    initialPath: string | null;
    serverFilters: Record<string, string>;
    initialAmountId: string | null;
}

export function AmountsClient(props: Props) {
    const { books, serverFilters } = props;
    const tModules = useTranslations('modules');
    const tGroup = useTranslations('common.filterGroups');
    const filterDefs = useMemo(
        () => buildAmountFilters((k, v) => tModules(k, v as never), (k) => tGroup(k as Parameters<typeof tGroup>[0]), { books }),
        [tModules, tGroup, books],
    );
    const filterCtx = useFilterContext(filterDefs, [...AMOUNT_FILTER_KEYS], { serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <AmountsInner {...props} filterDefs={filterDefs} />
        </FilterProvider>
    );
}

function AmountsInner({ books, payroll, initialBookId, initial, initialPath, initialAmountId, filterDefs }: Props & { filterDefs: ReturnType<typeof buildAmountFilters> }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const { state, hasActive, search } = useFilters();
    const bookId = state.book?.[0] ?? initialBookId;
    const book = books.find((b) => b.id === bookId) ?? null;
    const filter = { status: state.status?.[0], kind: state.kind?.[0] };
    const path = bookId ? obligationsPath(bookId, filter) : null;
    const list = useBankList<Row>(path, (cursor) => obligationsPath(bookId as string, filter, cursor), { path: initialPath, page: initial });
    const nameOf = useBankMemberName(t('erp.paymentMaster.member'));

    const [adding, setAdding] = useState(false);
    const [preparing, setPreparing] = useState(false);
    /** The form an approved return filled in; null when the person starts from nothing. */
    const [start, setStart] = useState<AmountForm | null>(null);
    const add = (from: AmountForm | null) => {
        setStart(from);
        setPreparing(false);
        setAdding(true);
    };
    const [openId, setOpenId] = useState<string | null>(initialAmountId);
    const open = useCallback((id: string | null) => {
        setOpenId(id);
        writeOpenPaymentRecord('amount', id);
    }, []);

    const term = search.trim().toLowerCase();
    const rows = useMemo(
        () => (term ? list.items.filter((r) => [r.label, r.payee?.legalName, r.amount].some((v) => v?.toLowerCase().includes(term))) : list.items),
        [list.items, term],
    );

    const columns = useMemo(() => {
        const withheld = <span className="text-content-muted">{t('erp.paymentMaster.amounts.withheld')}</span>;
        /** A salary's figure is withheld from a reader without payroll access, never shown as zero. */
        const figure = (text: string | null, currency: string) =>
            text === null ? withheld : <span className="whitespace-nowrap tabular-nums">{bankAmountText(text, currency, locale)}</span>;
        return createColumns<Row>([
                {
                    id: 'label',
                    header: t('erp.paymentMaster.amounts.colLabel'),
                    accessorFn: (r) => r.label ?? t('erp.paymentMaster.amounts.salary'),
                    cell: ({ row }) => (
                        <div className="min-w-0">
                            <p className="break-words text-content-emphasis">{row.original.label ?? t('erp.paymentMaster.amounts.salary')}</p>
                            {row.original.payee && <p className="break-words text-content-muted">{row.original.payee.legalName}</p>}
                        </div>
                    ),
                },
                {
                    id: 'amount',
                    header: t('erp.paymentMaster.amounts.colAmount'),
                    accessorFn: (r) => r.amount,
                    enableSorting: false,
                    cell: ({ row }) => figure(row.original.amount, row.original.currency),
                },
                {
                    id: 'remaining',
                    header: t('erp.paymentMaster.amounts.colRemaining'),
                    accessorFn: (r) => r.remaining,
                    enableSorting: false,
                    cell: ({ row }) =>
                        stillOwed(row.original) ? (
                            figure(row.original.remaining, row.original.currency)
                        ) : (
                            <span className="text-content-muted">{t('erp.paymentMaster.amounts.nothingOwed')}</span>
                        ),
                },
                {
                    id: 'due',
                    header: t('erp.paymentMaster.amounts.colDue'),
                    accessorFn: (r) => r.dueDay,
                    cell: ({ row }) => (row.original.dueDay ? <span className="whitespace-nowrap">{formatDate(row.original.dueDay)}</span> : withheld),
                },
                {
                    id: 'status',
                    header: t('erp.paymentMaster.colStatus'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={OBLIGATION_STATUS_VARIANT[row.original.status]} size="sm">
                            {t(`erp.paymentMaster.amounts.status.${row.original.status}`)}
                        </StatusBadge>
                    ),
                },
            ]);
    }, [t, locale]);

    const empty = !bookId
        ? { title: t('erp.ledger.noBooks'), description: t('erp.ledger.noBooksDesc') }
        : hasActive || term
          ? { title: t('erp.paymentMaster.amounts.noMatches'), description: t('erp.paymentMaster.noMatchesDesc') }
          : { title: t('erp.paymentMaster.amounts.noRecords'), description: t('erp.paymentMaster.amounts.noRecordsDesc') };

    return (
        <EntityListPage<Row>
            header={{
                title: t('erp.paymentMaster.amounts.title'),
                description: t('erp.paymentMaster.amounts.description'),
                back: { smart: true },
                actions: book?.prepare ? (
                    <>
                        <OverflowAction label={t('erp.paymentMaster.amounts.prepare.action')} onSelect={() => setPreparing(true)}>
                            <Button variant="secondary" onClick={() => setPreparing(true)} id="erp-payment-amounts-prepare">
                                {t('erp.paymentMaster.amounts.prepare.action')}
                            </Button>
                        </OverflowAction>
                        <PrimaryAction>
                            <Button variant="primary" icon={<Plus />} onClick={() => add(null)} id="erp-payment-amounts-add">
                                {t('erp.paymentMaster.amounts.add')}
                            </Button>
                        </PrimaryAction>
                    </>
                ) : undefined,
            }}
            kpis={<PaymentsNav current="amounts" bookId={bookId} />}
            banner={
                list.failed ? (
                    <InlineNotice variant="error" id="erp-payment-amounts-error">
                        {t('erp.paymentMaster.amounts.loadFailed')}
                    </InlineNotice>
                ) : undefined
            }
            filters={{ defs: filterDefs, searchId: 'erp-payment-amounts-search', searchPlaceholder: t('erp.paymentMaster.amounts.searchPlaceholder') }}
            table={{
                data: rows,
                columns,
                loading: list.loading,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                onRowClick: (row) => open(row.original.id),
                'data-testid': 'erp-payment-amounts-table',
                resourceName: (plural) => (plural ? t('erp.paymentMaster.amounts.resourcePlural') : t('erp.paymentMaster.amounts.resourceSingular')),
                emptyState: <EmptyState icon={Receipt2} title={empty.title} description={empty.description} />,
            }}
            tableFooter={
                list.hasMore ? (
                    <div className="flex justify-center pt-default">
                        <Button variant="secondary" onClick={() => void list.showMore()} loading={list.loadingMore} disabled={list.loadingMore} id="erp-payment-amounts-more">
                            {t('erp.paymentMaster.showMore')}
                        </Button>
                    </div>
                ) : undefined
            }
        >
            {openId && <AmountSheet key={openId} amountId={openId} nameOf={nameOf} onClose={() => open(null)} onChanged={list.reload} />}
            {bookId && (
                <PrepareFromReturnModal
                    bookId={bookId}
                    open={preparing}
                    onClose={() => setPreparing(false)}
                    onPick={add}
                    onOpenAmount={(id) => {
                        setPreparing(false);
                        open(id);
                    }}
                />
            )}
            {bookId && (
                <AddAmountModal
                    key={bookId}
                    bookId={bookId}
                    payroll={payroll}
                    start={start}
                    open={adding}
                    onClose={() => setAdding(false)}
                    onDone={(id) => {
                        setAdding(false);
                        list.reload();
                        open(id);
                    }}
                />
            )}
        </EntityListPage>
    );
}
