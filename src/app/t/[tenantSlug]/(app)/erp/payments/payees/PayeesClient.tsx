'use client';

/**
 * The payees of an ERP book (Inflect Business P21): the account each is paid
 * on, whether it is the one on the supplier's last approved bill, whether
 * another payee uses it too, and whether somebody else has verified it.
 */
import { useCallback, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus, Users } from '@inflect/ui/components/ui/icons/glyphs';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import {
    BILL_ACCOUNT_VARIANT,
    PAYEE_STATUS_VARIANT,
    accountTail,
    billAccountOf,
    payeesPath,
    writeOpenPaymentRecord,
    type PayeesPage,
    type PaymentBookChoice,
} from '@/lib/erp/payment-master-ui';
import { useBankList, useBankMemberName } from '../../bank/use-bank-work';
import { PaymentsNav } from '../PaymentsNav';
import { AddPayeeModal } from './AddPayeeModal';
import { PayeeSheet } from './PayeeSheet';
import { buildPayeeFilters, PAYEE_FILTER_KEYS } from './filter-defs';

type Row = PayeesPage['items'][number];

interface Props {
    books: PaymentBookChoice[];
    /** Whether the reader may name a salary and who is paid it. */
    payroll: boolean;
    initialBookId: string | null;
    initial: PayeesPage | null;
    initialPath: string | null;
    serverFilters: Record<string, string>;
    initialPayeeId: string | null;
}

export function PayeesClient(props: Props) {
    const { books, serverFilters } = props;
    const tModules = useTranslations('modules');
    const tGroup = useTranslations('common.filterGroups');
    const filterDefs = useMemo(
        () => buildPayeeFilters((k, v) => tModules(k, v as never), (k) => tGroup(k as Parameters<typeof tGroup>[0]), { books }),
        [tModules, tGroup, books],
    );
    const filterCtx = useFilterContext(filterDefs, [...PAYEE_FILTER_KEYS], { serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <PayeesInner {...props} filterDefs={filterDefs} />
        </FilterProvider>
    );
}

function PayeesInner({ books, payroll, initialBookId, initial, initialPath, initialPayeeId, filterDefs }: Props & { filterDefs: ReturnType<typeof buildPayeeFilters> }) {
    const t = useTranslations('modules');
    const { state, hasActive, search } = useFilters();
    const bookId = state.book?.[0] ?? initialBookId;
    const book = books.find((b) => b.id === bookId) ?? null;
    const filter = { status: state.status?.[0], kind: state.kind?.[0] };
    const path = bookId ? payeesPath(bookId, filter) : null;
    const list = useBankList<Row>(path, (cursor) => payeesPath(bookId as string, filter, cursor), { path: initialPath, page: initial });
    const nameOf = useBankMemberName(t('erp.paymentMaster.member'));

    const [adding, setAdding] = useState(false);
    const [openId, setOpenId] = useState<string | null>(initialPayeeId);
    const open = useCallback((id: string | null) => {
        setOpenId(id);
        writeOpenPaymentRecord('payee', id);
    }, []);

    const term = search.trim().toLowerCase();
    const rows = useMemo(
        () => (term ? list.items.filter((r) => [r.legalName, r.ibanTail].some((v) => v?.toLowerCase().includes(term))) : list.items),
        [list.items, term],
    );

    const columns = useMemo(
        () =>
            createColumns<Row>([
                {
                    id: 'name',
                    header: t('erp.paymentMaster.payees.colName'),
                    accessorFn: (r) => r.legalName,
                    cell: ({ row }) => (
                        <div className="min-w-0">
                            <p className="break-words text-content-emphasis">{row.original.legalName}</p>
                            <p className="text-content-muted">{t(`erp.paymentMaster.payees.kind.${row.original.payeeKind}`)}</p>
                        </div>
                    ),
                },
                {
                    id: 'account',
                    header: t('erp.paymentMaster.payees.colAccount'),
                    accessorFn: (r) => r.ibanTail,
                    enableSorting: false,
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{accountTail(row.original.ibanTail)}</span>,
                },
                {
                    id: 'bill',
                    header: t('erp.paymentMaster.payees.colBill'),
                    accessorFn: (r) => billAccountOf(r) ?? '',
                    cell: ({ row }) => {
                        const bill = billAccountOf(row.original);
                        return bill ? (
                            <StatusBadge variant={BILL_ACCOUNT_VARIANT[bill]} size="sm">
                                {t(`erp.paymentMaster.payees.bill.${bill}`)}
                            </StatusBadge>
                        ) : (
                            <span className="text-content-muted">{t('erp.paymentMaster.payees.billNone')}</span>
                        );
                    },
                },
                {
                    id: 'shared',
                    header: t('erp.paymentMaster.payees.colShared'),
                    accessorFn: (r) => r.sharedWithPayees,
                    cell: ({ row }) => <span className="tabular-nums">{row.original.sharedWithPayees}</span>,
                },
                {
                    id: 'status',
                    header: t('erp.paymentMaster.colStatus'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={PAYEE_STATUS_VARIANT[row.original.status]} size="sm">
                            {t(`erp.paymentMaster.payees.status.${row.original.status}`)}
                        </StatusBadge>
                    ),
                },
            ]),
        [t],
    );

    const empty = !bookId
        ? { title: t('erp.ledger.noBooks'), description: t('erp.ledger.noBooksDesc') }
        : hasActive || term
          ? { title: t('erp.paymentMaster.payees.noMatches'), description: t('erp.paymentMaster.noMatchesDesc') }
          : { title: t('erp.paymentMaster.payees.noRecords'), description: t('erp.paymentMaster.payees.noRecordsDesc') };

    return (
        <EntityListPage<Row>
            header={{
                title: t('erp.paymentMaster.payees.title'),
                description: t('erp.paymentMaster.payees.description'),
                back: { smart: true },
                actions: book?.prepare ? (
                    <Button variant="primary" icon={<Plus />} onClick={() => setAdding(true)} id="erp-payment-payees-add">
                        {t('erp.paymentMaster.payees.add')}
                    </Button>
                ) : undefined,
            }}
            kpis={<PaymentsNav current="payees" bookId={bookId} />}
            banner={
                list.failed ? (
                    <InlineNotice variant="error" id="erp-payment-payees-error">
                        {t('erp.paymentMaster.payees.loadFailed')}
                    </InlineNotice>
                ) : undefined
            }
            filters={{ defs: filterDefs, searchId: 'erp-payment-payees-search', searchPlaceholder: t('erp.paymentMaster.payees.searchPlaceholder') }}
            table={{
                data: rows,
                columns,
                loading: list.loading,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                onRowClick: (row) => open(row.original.id),
                'data-testid': 'erp-payment-payees-table',
                resourceName: (plural) => (plural ? t('erp.paymentMaster.payees.resourcePlural') : t('erp.paymentMaster.payees.resourceSingular')),
                emptyState: <EmptyState icon={Users} title={empty.title} description={empty.description} />,
            }}
            tableFooter={
                list.hasMore ? (
                    <div className="flex justify-center pt-default">
                        <Button variant="secondary" onClick={() => void list.showMore()} loading={list.loadingMore} disabled={list.loadingMore} id="erp-payment-payees-more">
                            {t('erp.paymentMaster.showMore')}
                        </Button>
                    </div>
                ) : undefined
            }
        >
            {openId && <PayeeSheet key={openId} payeeId={openId} nameOf={nameOf} onClose={() => open(null)} onChanged={list.reload} />}
            {bookId && (
                <AddPayeeModal
                    key={bookId}
                    bookId={bookId}
                    payroll={payroll}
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
