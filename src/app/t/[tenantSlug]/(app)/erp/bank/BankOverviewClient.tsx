'use client';

/**
 * The bank of one ERP book (Inflect Business P20.3c). Every figure is the
 * server's, per account in the account's own currency and overdue amounts
 * per currency: nothing is added across currencies or converted. An account
 * with no statement says so and is never shown as reconciled. A row opens
 * the account.
 */
import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { KPIStat } from '@/components/ui/metric';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { MoneyBills2 } from '@inflect/ui/components/ui/icons/glyphs/money-bills2';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import type { ErpBankOverviewView } from '@/app-layer/usecases/erp/bank-reconciliation';
import { bankAmountText, bankFeedFreshness, bankOverviewPath, ERP_BANK_STATE_VARIANT, type BankFeedFreshness } from '@/lib/erp/bank-ui';
import type { Wire } from '@/lib/erp/ledger-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { BankNav } from './BankNav';
import { ConnectBankAccountModal } from './ConnectBankAccountModal';
import { buildErpBankFilters, ERP_BANK_FILTER_KEYS, type BankFilterOptions } from './filter-defs';
import { useAssistantBook } from './use-assistant-book';

export type BankOverviewWire = Wire<ErpBankOverviewView>;
type AccountRow = BankOverviewWire['accounts'][number];

export interface BankBookOption {
    id: string;
    code: string;
    entityLabel: string;
    status: string;
    /** The server would take a new account in this book from this person. */
    canConnect: boolean;
}

interface Props {
    books: BankBookOption[];
    initialBookId: string | null;
    initial: BankOverviewWire | null;
    serverFilters: Record<string, string>;
}

const FEED_VARIANT: Partial<Record<BankFeedFreshness, 'error' | 'warning' | 'neutral'>> = { GAP: 'error', CONSENT_EXPIRED: 'warning', PAUSED: 'neutral' };

export function BankOverviewClient(props: Props) {
    const { books, serverFilters } = props;
    const tModules = useTranslations('modules');
    const tGroup = useTranslations('common.filterGroups');
    const options = useMemo<BankFilterOptions>(() => ({ books }), [books]);
    const defs = useMemo(
        () => buildErpBankFilters((k, v) => tModules(k, v as never), (k) => tGroup(k as Parameters<typeof tGroup>[0]), options),
        [tModules, tGroup, options],
    );
    const filterCtx = useFilterContext(defs, [...ERP_BANK_FILTER_KEYS], { serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <OverviewInner {...props} defs={defs} />
        </FilterProvider>
    );
}

function OverviewInner({ books, initialBookId, initial, defs }: Props & { defs: ReturnType<typeof buildErpBankFilters> }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const push = useGuardedPush();
    const href = useTenantHref();
    const { state, search } = useFilters();
    const [connecting, setConnecting] = useState(false);
    const bookId = state.book?.[0] ?? initialBookId;
    const book = books.find((b) => b.id === bookId) ?? null;
    useAssistantBook(bookId);

    const read = useTenantSWR<BankOverviewWire>(bookId ? bankOverviewPath(bookId) : null, {
        fallbackData: initial && bookId === initial.bookId ? initial : undefined,
    });
    const overview = read.data ?? null;
    const today = overview?.asOfDay ?? '';
    const term = search.trim().toLowerCase();
    const rows = useMemo(() => {
        const all = overview?.accounts ?? [];
        if (!term) return all;
        return all.filter((r) => [r.account.label, r.account.identifierTail, r.account.currency].some((v) => v.toLowerCase().includes(term)));
    }, [overview, term]);

    // Feeds appear only where they can be used, or where an account already has one.
    const showsFeeds = !overview || overview.feedsActive || overview.accounts.some((r) => r.feed !== null);
    const columns = useMemo(
        () =>
            createColumns<AccountRow>([
                {
                    id: 'account',
                    header: t('erp.bank.overview.colAccount'),
                    accessorFn: (r) => r.account.label,
                    cell: ({ row }) => (
                        <span className="flex flex-col">
                            <span className="font-medium text-content-default">{row.original.account.label}</span>
                            <span className="whitespace-nowrap font-mono text-xs text-content-muted">•••• {row.original.account.identifierTail}</span>
                        </span>
                    ),
                },
                {
                    id: 'currency',
                    header: t('erp.bank.overview.colCurrency'),
                    accessorFn: (r) => r.account.currency,
                    cell: ({ row }) => <span>{row.original.account.currency}</span>,
                },
                {
                    id: 'state',
                    header: t('erp.bank.overview.colState'),
                    accessorFn: (r) => r.state,
                    cell: ({ row }) => (
                        <span className="flex flex-col items-start gap-tight">
                            <StatusBadge variant={ERP_BANK_STATE_VARIANT[row.original.state]} size="sm">
                                {t(`erp.bank.state.${row.original.state}`)}
                            </StatusBadge>
                            {row.original.asOfDay && (
                                <span className="text-xs text-content-muted">{t('erp.bank.overview.asOf', { day: formatDate(row.original.asOfDay) })}</span>
                            )}
                            {row.original.linesInReview > 0 && (
                                <span className="text-xs text-content-muted">{t('erp.bank.overview.linesInReview', { count: row.original.linesInReview })}</span>
                            )}
                            {row.original.gapCount > 0 && (
                                <span className="text-xs text-content-muted">{t('erp.bank.overview.gaps', { count: row.original.gapCount })}</span>
                            )}
                        </span>
                    ),
                },
                {
                    id: 'bankBalance',
                    header: t('erp.bank.overview.colBankBalance'),
                    accessorFn: (r) => r.bankBalance ?? '',
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap tabular-nums">{bankAmountText(row.original.bankBalance, row.original.account.currency, locale)}</span>
                    ),
                },
                {
                    id: 'ledgerBalance',
                    header: t('erp.bank.overview.colLedgerBalance'),
                    accessorFn: (r) => r.ledgerBalance,
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap tabular-nums">{bankAmountText(row.original.ledgerBalance, row.original.account.currency, locale)}</span>
                    ),
                },
                {
                    id: 'unmatched',
                    header: t('erp.bank.overview.colUnmatched'),
                    accessorFn: (r) => r.unmatched,
                    cell: ({ row }) => (
                        <span className="flex flex-col">
                            <span className="whitespace-nowrap tabular-nums">{bankAmountText(row.original.unmatched, row.original.account.currency, locale)}</span>
                            <span className="text-xs text-content-muted">{t('erp.bank.overview.unmatchedCount', { count: row.original.unmatchedCount })}</span>
                        </span>
                    ),
                },
                ...(showsFeeds
                    ? createColumns<AccountRow>([
                        {
                            id: 'feed',
                            header: t('erp.bank.overview.colFeed'),
                            accessorFn: (r) => bankFeedFreshness(r.feed, today),
                            cell: ({ row }) => {
                                const feed = row.original.feed;
                                const freshness = bankFeedFreshness(feed, today);
                                const variant = FEED_VARIANT[freshness];
                                const readAt = feed?.lastSuccessAt ? t('erp.bank.overview.lastRead', { when: formatDateTime(feed.lastSuccessAt) }) : null;
                                return (
                                    <span className="flex flex-col items-start gap-tight text-sm">
                                        {variant ? (
                                            <StatusBadge variant={variant} size="sm">
                                                {t(`erp.bank.feedState.${freshness}`)}
                                            </StatusBadge>
                                        ) : (
                                            freshness !== 'READ' && <span className="text-content-muted">{t(`erp.bank.feedState.${freshness}`)}</span>
                                        )}
                                        {readAt && <span className="text-content-muted">{readAt}</span>}
                                    </span>
                                );
                            },
                        },
                      ])
                    : []),
            ]),
        [t, locale, today, showsFeeds],
    );

    const connectedLedgerAccountIds = useMemo(() => (overview?.accounts ?? []).map((r) => r.account.ledgerAccountId), [overview]);
    const query = bookId ? `&book=${bookId}` : '';
    const unmatchedCount = (overview?.accounts ?? []).reduce((n, a) => n + a.unmatchedCount, 0);
    const overdueValue = (side: BankOverviewWire['overdue']['customers']) =>
        side.length === 0 ? (
            t('erp.bank.overview.noneOverdue')
        ) : (
            <span className="flex flex-col gap-tight">
                {side.map((o) => (
                    <span key={o.currency}>{bankAmountText(o.amount, o.currency, locale)}</span>
                ))}
            </span>
        );
    const overdueWho = (side: BankOverviewWire['overdue']['customers'], key: 'overdueCustomersWho' | 'overdueSuppliersWho') =>
        side.length === 0 ? undefined : side.map((o) => t(`erp.bank.overview.${key}`, { count: o.counterparties, currency: o.currency })).join(' · ');

    const kpis = overview ? (
        <div className="grid grid-cols-2 gap-default md:grid-cols-5" id="erp-bank-kpis">
            <KPIStat
                size="sm"
                label={t('erp.bank.overview.kpiUnmatched')}
                value={unmatchedCount}
                description={t('erp.bank.overview.kpiUnmatchedDesc', { count: overview.accounts.filter((a) => a.unmatchedCount > 0).length })}
                data-testid="erp-bank-kpi-unmatched"
            />
            <KPIStat
                size="sm"
                label={t('erp.bank.overview.kpiMatches')}
                value={overview.matchesToDecide}
                href={href(`/erp/bank/matches?status=PROPOSED${query}`)}
                data-testid="erp-bank-kpi-matches"
            />
            <KPIStat
                size="sm"
                label={t('erp.bank.overview.kpiUnmatches')}
                value={overview.unmatchesToDecide}
                href={href(`/erp/bank/matches?status=UNMATCH_REQUESTED${query}`)}
                data-testid="erp-bank-kpi-unmatches"
            />
            <KPIStat
                size="sm"
                label={t('erp.bank.overview.kpiCustomers')}
                value={overdueValue(overview.overdue.customers)}
                description={overdueWho(overview.overdue.customers, 'overdueCustomersWho')}
                data-testid="erp-bank-kpi-customers"
            />
            <KPIStat
                size="sm"
                label={t('erp.bank.overview.kpiSuppliers')}
                value={overdueValue(overview.overdue.suppliers)}
                description={overdueWho(overview.overdue.suppliers, 'overdueSuppliersWho')}
                data-testid="erp-bank-kpi-suppliers"
            />
        </div>
    ) : undefined;

    const empty = !bookId
        ? { title: t('erp.bank.overview.noBooks'), description: t('erp.bank.overview.noBooksDesc') }
        : term && (overview?.accounts.length ?? 0) > 0
          ? { title: t('erp.bank.overview.emptyMatchingTitle'), description: t('erp.bank.overview.emptyMatchingDesc') }
          : { title: t('erp.bank.overview.emptyTitle'), description: t('erp.bank.overview.emptyDesc') };

    return (
        <EntityListPage<AccountRow>
            header={{
                title: t('erp.bank.overview.title'),
                description: t('erp.bank.overview.description'),
                actions: book?.canConnect ? (
                    <Button variant="primary" icon={<Plus />} onClick={() => setConnecting(true)} id="erp-bank-connect">
                        {t('erp.bank.overview.addAccount')}
                    </Button>
                ) : undefined,
            }}
            kpis={kpis}
            banner={
                <div className="space-y-default">
                    <BankNav current="overview" bookId={bookId} />
                    {overview && !overview.feedsActive && showsFeeds && (
                        <InlineNotice variant="warning" id="erp-bank-feeds-paused">
                            {t('erp.bank.feedsPaused')}
                        </InlineNotice>
                    )}
                    {read.error && (
                        <InlineNotice variant="error" id="erp-bank-error">
                            {t('erp.bank.overview.loadFailed')}
                        </InlineNotice>
                    )}
                </div>
            }
            filters={{ defs, searchId: 'erp-bank-search', searchPlaceholder: t('erp.bank.overview.searchPlaceholder') }}
            table={{
                data: rows,
                columns,
                loading: read.isLoading && !overview,
                getRowId: (r) => r.account.id,
                selectionEnabled: false,
                onRowClick: (row) => push(href(`/erp/bank/accounts/${row.original.account.id}`)),
                'data-testid': 'erp-bank-accounts-table',
                resourceName: (plural) => (plural ? t('erp.bank.overview.resourcePlural') : t('erp.bank.overview.resourceSingular')),
                emptyState: <EmptyState icon={MoneyBills2} title={empty.title} description={empty.description} />,
            }}
        >
            {bookId && (
                <ConnectBankAccountModal
                    bookId={bookId}
                    connectedLedgerAccountIds={connectedLedgerAccountIds}
                    open={connecting}
                    onClose={() => setConnecting(false)}
                    onDone={(bankAccountId) => {
                        setConnecting(false);
                        push(href(`/erp/bank/accounts/${bankAccountId}`));
                    }}
                />
            )}
        </EntityListPage>
    );
}
