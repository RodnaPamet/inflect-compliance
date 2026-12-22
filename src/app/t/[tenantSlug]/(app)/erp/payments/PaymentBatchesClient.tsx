'use client';

/**
 * A book's payment batches (Inflect Business P21.4), newest first. A row
 * opens the batch on its own page; a new one opens there too, so what comes
 * next is never hidden behind the list.
 */
import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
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
import { bankAmountText } from '@/lib/erp/bank-match-ui';
import { PAYMENT_BATCH_STATUS_VARIANT, paymentBatchesPath, type PaymentBatchesPage, type PaymentBatchRow } from '@/lib/erp/payment-ui';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { useBankList } from '../bank/use-bank-work';
import { BatchFormModal } from './BatchFormModal';
import { buildPaymentBatchFilters, PAYMENT_BATCH_FILTER_KEYS } from './filter-defs';
import { PaymentsNav } from './PaymentsNav';

interface Props {
    /** `prepare` is this person's standing in each book, as the server decided it. */
    books: Array<{ id: string; code: string; entityLabel: string; prepare: boolean }>;
    initialBookId: string | null;
    initial: PaymentBatchesPage | null;
    initialPath: string | null;
    serverFilters: Record<string, string>;
    payroll: boolean;
}

export function PaymentBatchesClient(props: Props) {
    const { books, serverFilters } = props;
    const tModules = useTranslations('modules');
    const tGroup = useTranslations('common.filterGroups');
    const filterDefs = useMemo(
        () => buildPaymentBatchFilters((k, v) => tModules(k, v as never), (k) => tGroup(k as Parameters<typeof tGroup>[0]), { books }),
        [tModules, tGroup, books],
    );
    const filterCtx = useFilterContext(filterDefs, [...PAYMENT_BATCH_FILTER_KEYS], { serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <BatchesInner {...props} filterDefs={filterDefs} />
        </FilterProvider>
    );
}

function BatchesInner({ books, initialBookId, initial, initialPath, payroll, filterDefs }: Props & { filterDefs: ReturnType<typeof buildPaymentBatchFilters> }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const router = useRouter();
    const guardedPush = useGuardedPush();
    const href = useTenantHref();
    const { state, hasActive, search } = useFilters();
    const bookId = state.book?.[0] ?? initialBookId;
    const filter = { status: state.status?.[0], kind: state.kind?.[0] };
    const path = bookId ? paymentBatchesPath(bookId, filter) : null;
    const list = useBankList<PaymentBatchRow>(path, (cursor) => paymentBatchesPath(bookId as string, filter, cursor), { path: initialPath, page: initial });
    const [creating, setCreating] = useState(false);
    const prepare = books.find((b) => b.id === bookId)?.prepare ?? false;

    const term = search.trim().toLowerCase();
    const rows = useMemo(
        () => (term ? list.items.filter((b) => [String(b.batchNumber), b.total ?? '', b.bankAccount.label ?? ''].some((v) => v.toLowerCase().includes(term))) : list.items),
        [list.items, term],
    );

    const columns = useMemo(
        () =>
            createColumns<PaymentBatchRow>([
                {
                    id: 'number',
                    header: t('erp.payments.colNumber'),
                    accessorFn: (r) => r.batchNumber,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-emphasis">{t('erp.payments.batchTitle', { number: String(row.original.batchNumber) })}</span>,
                },
                {
                    id: 'status',
                    header: t('erp.payments.colStatus'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={PAYMENT_BATCH_STATUS_VARIANT[row.original.status]} size="sm">
                            {t(`erp.payments.status.${row.original.status}`)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'kind',
                    header: t('erp.payments.colKind'),
                    accessorFn: (r) => r.kind,
                    cell: ({ row }) => <span className="whitespace-nowrap">{t(`erp.payments.kind.${row.original.kind}`)}</span>,
                },
                {
                    id: 'day',
                    header: t('erp.payments.colDay'),
                    accessorFn: (r) => r.executionDay,
                    cell: ({ row }) => <span className="whitespace-nowrap">{formatDate(row.original.executionDay)}</span>,
                },
                {
                    id: 'total',
                    header: t('erp.payments.colTotal'),
                    accessorFn: (r) => r.total,
                    enableSorting: false,
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{row.original.total === null ? t('erp.paymentMaster.amounts.withheld') : bankAmountText(row.original.total, row.original.currency, locale)}</span>,
                },
                {
                    id: 'count',
                    header: t('erp.payments.colCount'),
                    accessorFn: (r) => r.lineCount,
                    cell: ({ row }) => <span className="tabular-nums">{row.original.lineCount}</span>,
                },
                {
                    id: 'account',
                    header: t('erp.payments.colAccount'),
                    accessorFn: (r) => r.bankAccount.label ?? '',
                    cell: ({ row }) => <span className="line-clamp-2 max-w-xs whitespace-normal break-words text-content-muted">{row.original.bankAccount.label ?? '—'}</span>,
                },
            ]),
        [t, locale],
    );

    const empty = !bookId
        ? { title: t('erp.ledger.noBooks'), description: t('erp.ledger.noBooksDesc') }
        : hasActive || term
          ? { title: t('erp.payments.emptyMatchingTitle'), description: t('erp.payments.emptyMatchingDesc') }
          : { title: t('erp.payments.emptyTitle'), description: t('erp.payments.emptyDesc') };

    return (
        <EntityListPage<PaymentBatchRow>
            header={{
                title: t('erp.payments.title'),
                description: t('erp.payments.description'),
                back: { smart: true },
                actions: prepare ? (
                    <Button variant="primary" icon={<Plus />} onClick={() => setCreating(true)} id="erp-payment-batch-new">
                        {t('erp.payments.new')}
                    </Button>
                ) : undefined,
            }}
            kpis={<PaymentsNav current="batches" bookId={bookId} />}
            banner={
                list.failed ? (
                    <InlineNotice variant="error" id="erp-payment-batches-error">
                        {t('erp.payments.loadFailed')}
                    </InlineNotice>
                ) : undefined
            }
            filters={{ defs: filterDefs, searchId: 'erp-payment-batches-search', searchPlaceholder: t('erp.payments.searchPlaceholder') }}
            table={{
                data: rows,
                columns,
                loading: list.loading,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                onRowClick: (row) => guardedPush(href(`/erp/payments/${row.original.id}`)),
                'data-testid': 'erp-payment-batches-table',
                resourceName: (plural) => (plural ? t('erp.payments.resourcePlural') : t('erp.payments.resourceSingular')),
                emptyState: <EmptyState icon={BulletList} title={empty.title} description={empty.description} />,
            }}
            tableFooter={
                list.hasMore ? (
                    <div className="flex justify-center pt-default">
                        <Button variant="secondary" onClick={() => void list.showMore()} loading={list.loadingMore} disabled={list.loadingMore} id="erp-payment-batches-more">
                            {t('erp.payments.showMore')}
                        </Button>
                    </div>
                ) : undefined
            }
        >
            {creating && bookId && (
                <BatchFormModal
                    bookId={bookId}
                    payroll={payroll}
                    start={{ mode: 'create' }}
                    onClose={() => setCreating(false)}
                    onSaved={(batch) => router.push(href(`/erp/payments/${batch.id}`))}
                />
            )}
        </EntityListPage>
    );
}
