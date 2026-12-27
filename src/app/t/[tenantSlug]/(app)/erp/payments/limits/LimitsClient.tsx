'use client';

/**
 * What each bank account of an ERP book may pay (Inflect Business P21): the
 * limit in force, the one proposed, and the ones they replaced.
 */
import { useCallback, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Gauge6, Plus } from '@inflect/ui/components/ui/icons/glyphs';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { bankAmountText } from '@/lib/erp/bank-match-ui';
import {
    LIMIT_STATUS_VARIANT,
    limitsPath,
    writeOpenPaymentRecord,
    type LimitsPage,
    type PaymentBookChoice,
} from '@/lib/erp/payment-master-ui';
import { useBankList, useBankMemberName } from '../../bank/use-bank-work';
import { PaymentsNav } from '../PaymentsNav';
import { ProposeLimitModal } from './ProposeLimitModal';
import { LimitSheet } from './LimitSheet';
import { buildLimitFilters, LIMIT_FILTER_KEYS } from './filter-defs';

type Row = LimitsPage['items'][number];

interface Props {
    books: PaymentBookChoice[];
    initialBookId: string | null;
    initial: LimitsPage | null;
    initialPath: string | null;
    serverFilters: Record<string, string>;
    initialLimitId: string | null;
}

export function LimitsClient(props: Props) {
    const { books, serverFilters } = props;
    const tModules = useTranslations('modules');
    const tGroup = useTranslations('common.filterGroups');
    const filterDefs = useMemo(
        () => buildLimitFilters((k, v) => tModules(k, v as never), (k) => tGroup(k as Parameters<typeof tGroup>[0]), { books }),
        [tModules, tGroup, books],
    );
    const filterCtx = useFilterContext(filterDefs, [...LIMIT_FILTER_KEYS], { serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <LimitsInner {...props} filterDefs={filterDefs} />
        </FilterProvider>
    );
}

function LimitsInner({ books, initialBookId, initial, initialPath, initialLimitId, filterDefs }: Props & { filterDefs: ReturnType<typeof buildLimitFilters> }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const { state, hasActive, search } = useFilters();
    const bookId = state.book?.[0] ?? initialBookId;
    const book = books.find((b) => b.id === bookId) ?? null;
    const filter = { status: state.status?.[0] };
    const path = bookId ? limitsPath(bookId, filter) : null;
    const list = useBankList<Row>(path, (cursor) => limitsPath(bookId as string, filter, cursor), { path: initialPath, page: initial });
    const nameOf = useBankMemberName(t('erp.paymentMaster.member'));

    const [adding, setAdding] = useState(false);
    const [openId, setOpenId] = useState<string | null>(initialLimitId);
    const open = useCallback((id: string | null) => {
        setOpenId(id);
        writeOpenPaymentRecord('limit', id);
    }, []);

    const term = search.trim().toLowerCase();
    const rows = useMemo(
        () => (term ? list.items.filter((r) => [r.bankAccount.label, r.bankAccount.tail].some((v) => v?.toLowerCase().includes(term))) : list.items),
        [list.items, term],
    );
    const money = useCallback((row: Row, text: string) => (row.bankAccount.currency ? bankAmountText(text, row.bankAccount.currency, locale) : text), [locale]);

    const columns = useMemo(
        () =>
            createColumns<Row>([
                {
                    id: 'account',
                    header: t('erp.paymentMaster.limits.colAccount'),
                    accessorFn: (r) => r.bankAccount.label ?? '',
                    cell: ({ row }) => (
                        <div className="min-w-0">
                            <p className="break-words text-content-emphasis">{row.original.bankAccount.label ?? t('erp.paymentMaster.limits.unknownAccount')}</p>
                            <p className="text-content-muted">{t('erp.paymentMaster.limits.revision', { number: row.original.revision })}</p>
                        </div>
                    ),
                },
                {
                    id: 'payment',
                    header: t('erp.paymentMaster.limits.colPayment'),
                    accessorFn: (r) => r.instructionMax,
                    enableSorting: false,
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{money(row.original, row.original.instructionMax)}</span>,
                },
                {
                    id: 'day',
                    header: t('erp.paymentMaster.limits.colDay'),
                    accessorFn: (r) => r.dayMax,
                    enableSorting: false,
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{money(row.original, row.original.dayMax)}</span>,
                },
                {
                    id: 'second',
                    header: t('erp.paymentMaster.limits.colSecond'),
                    accessorFn: (r) => r.secondApproverFrom ?? '',
                    enableSorting: false,
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap tabular-nums">
                            {row.original.secondApproverFrom ? money(row.original, row.original.secondApproverFrom) : t('erp.paymentMaster.limits.secondNever')}
                        </span>
                    ),
                },
                {
                    id: 'status',
                    header: t('erp.paymentMaster.colStatus'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={LIMIT_STATUS_VARIANT[row.original.status]} size="sm">
                            {t(`erp.paymentMaster.limits.status.${row.original.status}`)}
                        </StatusBadge>
                    ),
                },
            ]),
        [t, money],
    );

    const empty = !bookId
        ? { title: t('erp.ledger.noBooks'), description: t('erp.ledger.noBooksDesc') }
        : hasActive || term
          ? { title: t('erp.paymentMaster.limits.noMatches'), description: t('erp.paymentMaster.noMatchesDesc') }
          : { title: t('erp.paymentMaster.limits.noRecords'), description: t('erp.paymentMaster.limits.noRecordsDesc') };

    return (
        <EntityListPage<Row>
            header={{
                title: t('erp.paymentMaster.limits.title'),
                description: t('erp.paymentMaster.limits.description'),
                back: { smart: true },
                actions: book?.prepare ? (
                    <Button variant="primary" icon={<Plus />} onClick={() => setAdding(true)} id="erp-payment-limits-add">
                        {t('erp.paymentMaster.limits.add')}
                    </Button>
                ) : undefined,
            }}
            kpis={<PaymentsNav current="limits" bookId={bookId} />}
            banner={
                list.failed ? (
                    <InlineNotice variant="error" id="erp-payment-limits-error">
                        {t('erp.paymentMaster.limits.loadFailed')}
                    </InlineNotice>
                ) : undefined
            }
            filters={{ defs: filterDefs, searchId: 'erp-payment-limits-search', searchPlaceholder: t('erp.paymentMaster.limits.searchPlaceholder') }}
            table={{
                data: rows,
                columns,
                loading: list.loading,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                onRowClick: (row) => open(row.original.id),
                'data-testid': 'erp-payment-limits-table',
                resourceName: (plural) => (plural ? t('erp.paymentMaster.limits.resourcePlural') : t('erp.paymentMaster.limits.resourceSingular')),
                emptyState: <EmptyState icon={Gauge6} title={empty.title} description={empty.description} />,
            }}
            tableFooter={
                list.hasMore ? (
                    <div className="flex justify-center pt-default">
                        <Button variant="secondary" onClick={() => void list.showMore()} loading={list.loadingMore} disabled={list.loadingMore} id="erp-payment-limits-more">
                            {t('erp.paymentMaster.showMore')}
                        </Button>
                    </div>
                ) : undefined
            }
        >
            {openId && <LimitSheet key={openId} limitId={openId} nameOf={nameOf} onClose={() => open(null)} onChanged={list.reload} onOpenLimit={open} />}
            {bookId && (
                <ProposeLimitModal
                    key={bookId}
                    bookId={bookId}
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
