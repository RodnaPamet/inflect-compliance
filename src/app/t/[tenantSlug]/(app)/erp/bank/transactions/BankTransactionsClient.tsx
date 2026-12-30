'use client';

/**
 * The bank's work list (Inflect Business P20.3): each transaction with what
 * is still unmatched, the best suggestion and any match already waiting for
 * approval. A row opens the transaction beside the list, where a person sees
 * why each match is proposed and proposes one.
 */
import { useCallback, useMemo, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { createColumns } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantHref } from '@/lib/tenant-context-provider';
import {
    BANK_CERTAINTY_VARIANT,
    bankAccountName,
    bankAmountText,
    bankMovementsPath,
    writeOpenBankRecord,
    type BankAccountChoice,
    type BankMovementRow,
    type BankMovementsPage,
} from '@/lib/erp/bank-match-ui';
import { BankNav } from '../BankNav';
import { useAssistantBook } from '../use-assistant-book';
import { useBankList } from '../use-bank-work';
import { BANK_TRANSACTION_FILTER_KEYS, buildBankTransactionFilters, type BankTransactionFilterOptions } from './filter-defs';
import { TransactionSheet } from './TransactionSheet';

interface Props {
    books: Array<{ id: string; code: string; entityLabel: string; status: string }>;
    initialBookId: string | null;
    initialAccounts: Array<{ id: string; name: string }>;
    initial: BankMovementsPage | null;
    initialPath: string | null;
    serverFilters: Record<string, string>;
    /** The reader may propose a match; decided on the server. */
    mayPropose: boolean;
    /** May say that one transaction repeats another. */
    mayCorrect: boolean;
    initialTransactionId: string | null;
}

function useFilterDefs(options: BankTransactionFilterOptions) {
    const tModules = useTranslations('modules');
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(
        () => buildBankTransactionFilters((k, v) => tModules(k, v as never), (k) => tGroup(k as Parameters<typeof tGroup>[0]), options),
        [tModules, tGroup, options],
    );
}

export function BankTransactionsClient(props: Props) {
    const { books, initialAccounts, serverFilters } = props;
    const seedDefs = useFilterDefs(useMemo(() => ({ books, accounts: initialAccounts }), [books, initialAccounts]));
    const filterCtx = useFilterContext(seedDefs, [...BANK_TRANSACTION_FILTER_KEYS], { serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <TransactionsInner {...props} />
        </FilterProvider>
    );
}

function TransactionsInner({ books, initialBookId, initialAccounts, initial, initialPath, mayPropose, mayCorrect, initialTransactionId }: Props) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const tenantHref = useTenantHref();
    const { state, hasActive, search } = useFilters();
    const bookId = state.book?.[0] ?? initialBookId;

    const accountsRead = useTenantSWR<{ items: BankAccountChoice[] }>(bookId ? `/erp/books/${bookId}/bank-accounts?includeClosed=true` : null);
    const accounts = useMemo(
        () => accountsRead.data?.items.map((a) => ({ id: a.id, name: bankAccountName(a) })) ?? (bookId === initialBookId ? initialAccounts : []),
        [accountsRead.data, bookId, initialBookId, initialAccounts],
    );
    const filterDefs = useFilterDefs(useMemo(() => ({ books, accounts }), [books, accounts]));

    const filter = { bankAccountId: accounts.find((a) => a.id === state.account?.[0])?.id, state: state.state?.[0] };
    const path = bookId ? bankMovementsPath(bookId, filter) : null;
    const list = useBankList<BankMovementRow>(path, (cursor) => bankMovementsPath(bookId as string, filter, cursor), { path: initialPath, page: initial });

    const [openId, setOpenId] = useState<string | null>(initialTransactionId);
    const open = useCallback((id: string | null) => {
        setOpenId(id);
        writeOpenBankRecord('transaction', id);
    }, []);

    useAssistantBook(bookId, filter.bankAccountId ?? null, openId);

    const term = search.trim().toLowerCase();
    const rows = useMemo(() => {
        if (!term) return list.items;
        return list.items.filter((m) => [m.payer, m.reference, m.narrative, m.amount].some((v) => (v ?? '').toLowerCase().includes(term)));
    }, [list.items, term]);

    const columns = useMemo(
        () =>
            createColumns<BankMovementRow>([
                {
                    id: 'day',
                    header: t('erp.bankWork.transactions.colDay'),
                    accessorFn: (r) => r.bookingDay,
                    cell: ({ row }) => <span className="whitespace-nowrap">{formatDate(row.original.bookingDay)}</span>,
                },
                {
                    id: 'account',
                    header: t('erp.bankWork.transactions.colAccount'),
                    accessorFn: (r) => accounts.find((a) => a.id === r.bankAccountId)?.name ?? '',
                    cell: ({ row }) => <span className="text-content-muted">{accounts.find((a) => a.id === row.original.bankAccountId)?.name ?? '—'}</span>,
                },
                {
                    id: 'payer',
                    header: t('erp.bankWork.transactions.colPayer'),
                    accessorFn: (r) => r.payer ?? '',
                    cell: ({ row }) => <span className="line-clamp-2 max-w-[12rem] whitespace-normal break-words text-content-default">{row.original.payer ?? '—'}</span>,
                },
                {
                    id: 'reference',
                    header: t('erp.bankWork.transactions.colReference'),
                    accessorFn: (r) => r.reference ?? r.narrative ?? '',
                    cell: ({ row }) => <span className="line-clamp-2 max-w-[14rem] whitespace-normal break-words text-content-muted">{row.original.reference ?? row.original.narrative ?? '—'}</span>,
                },
                {
                    id: 'amount',
                    header: t('erp.bankWork.transactions.colAmount'),
                    accessorFn: (r) => r.signedMinor,
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{bankAmountText(row.original.amount, row.original.currency, locale)}</span>,
                },
                {
                    id: 'unmatched',
                    header: t('erp.bankWork.transactions.colUnmatched'),
                    accessorFn: (r) => r.remaining,
                    enableSorting: false,
                    cell: ({ row }) =>
                        row.original.matched ? (
                            <span className="text-content-muted">{t('erp.bankWork.transactions.matchedInFull')}</span>
                        ) : (
                            <span className="whitespace-nowrap tabular-nums">{bankAmountText(row.original.remaining, row.original.currency, locale)}</span>
                        ),
                },
                {
                    id: 'suggestion',
                    header: t('erp.bankWork.transactions.colSuggestion'),
                    accessorFn: (r) => r.suggestion?.certainty ?? '',
                    cell: ({ row }) => {
                        const { pendingMatchIds, suggestion } = row.original;
                        if (pendingMatchIds.length > 0) {
                            return (
                                <Link href={tenantHref(`/erp/bank/matches?match=${pendingMatchIds[0]}`)} prefetch={false} onClick={(e) => e.stopPropagation()}>
                                    <StatusBadge variant="info" size="sm">
                                        {t('erp.bankWork.transactions.pendingMatch')}
                                    </StatusBadge>
                                </Link>
                            );
                        }
                        if (!suggestion) return <span className="text-content-muted">{t('erp.bankWork.transactions.noSuggestion')}</span>;
                        return (
                            <StatusBadge variant={BANK_CERTAINTY_VARIANT[suggestion.certainty]} size="sm">
                                {t(`erp.bankWork.transactions.certainty.${suggestion.certainty}`)}
                            </StatusBadge>
                        );
                    },
                },
            ]),
        [t, locale, accounts, tenantHref],
    );

    const empty = !bookId
        ? { title: t('erp.ledger.noBooks'), description: t('erp.ledger.noBooksDesc') }
        : hasActive || term
          ? { title: t('erp.bankWork.transactions.emptyMatchingTitle'), description: t('erp.bankWork.transactions.emptyMatchingDesc') }
          : { title: t('erp.bankWork.transactions.emptyTitle'), description: t('erp.bankWork.transactions.emptyDesc') };

    return (
        <EntityListPage<BankMovementRow>
            header={{ title: t('erp.bankWork.transactions.title'), description: t('erp.bankWork.transactions.description'), back: { smart: true } }}
            kpis={<BankNav current="transactions" bookId={bookId} />}
            banner={
                list.failed ? (
                    <InlineNotice variant="error" id="erp-bank-transactions-error">
                        {t('erp.bankWork.transactions.loadFailed')}
                    </InlineNotice>
                ) : undefined
            }
            filters={{ defs: filterDefs, searchId: 'erp-bank-transactions-search', searchPlaceholder: t('erp.bankWork.transactions.searchPlaceholder') }}
            table={{
                data: rows,
                columns,
                loading: list.loading,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                onRowClick: (row) => open(row.original.id),
                'data-testid': 'erp-bank-transactions-table',
                resourceName: (plural) => (plural ? t('erp.bankWork.transactions.resourcePlural') : t('erp.bankWork.transactions.resourceSingular')),
                emptyState: <EmptyState icon={BulletList} title={empty.title} description={empty.description} />,
            }}
            tableFooter={
                list.hasMore ? (
                    <div className="flex justify-center pt-default">
                        <Button variant="secondary" onClick={() => void list.showMore()} loading={list.loadingMore} disabled={list.loadingMore} id="erp-bank-transactions-more">
                            {t('erp.bankWork.transactions.showMore')}
                        </Button>
                    </div>
                ) : undefined
            }
        >
            {openId && bookId && (
                <TransactionSheet
                    key={openId}
                    transactionId={openId}
                    bookId={bookId}
                    row={list.items.find((m) => m.id === openId) ?? null}
                    accounts={accounts}
                    mayPropose={mayPropose}
                    mayCorrect={mayCorrect}
                    onClose={() => open(null)}
                    onProposed={list.reload}
                />
            )}
        </EntityListPage>
    );
}
