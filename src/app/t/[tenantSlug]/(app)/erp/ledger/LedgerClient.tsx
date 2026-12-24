'use client';

/**
 * The ERP general ledger (Inflect Business P15.3b): one book's trial balance
 * over a window of periods, per currency, with each account's balance
 * brought forward, its turnover in the window and its closing balance. Every
 * figure is the server's, summed from posted journal lines; nothing is added
 * up here. A row opens the account's ledger for the same window.
 */
import { useMemo } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { createColumns } from '@/components/ui/table';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { KPIStat } from '@/components/ui/metric';
import { StatusBadge } from '@/components/ui/status-badge';
import { buttonVariants } from '@/components/ui/button-variants';
import { Receipt2 } from '@inflect/ui/components/ui/icons/glyphs/receipt2';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { ApiClientError } from '@/lib/api-client';
import type { getErpTrialBalance } from '@/app-layer/usecases/erp/ledger-reports';
import type { ErpLedgerAffordances } from '@/app-layer/usecases/erp/ledger-screens';
import { ledgerAmountText, trialBalancePath, type Wire } from '@/lib/erp/ledger-ui';
import { buildErpLedgerFilters, ERP_LEDGER_FILTER_KEYS, type LedgerFilterOptions } from './filter-defs';

export type TrialBalanceWire = Wire<Awaited<ReturnType<typeof getErpTrialBalance>>>;
type TrialSection = TrialBalanceWire['currencies'][number];
type TrialRow = TrialSection['rows'][number];

export interface LedgerBookWire {
    id: string;
    code: string;
    entityLabel: string;
    status: string;
}

interface Props {
    books: LedgerBookWire[];
    initialBookId: string | null;
    initialPeriods: string[];
    initialTrial: TrialBalanceWire | null;
    initialPath: string | null;
    initialRefusal: string | null;
    serverFilters: Record<string, string>;
    can: ErpLedgerAffordances;
}

function useFilterDefs(options: LedgerFilterOptions) {
    const tModules = useTranslations('modules');
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(
        () => buildErpLedgerFilters((k, v) => tModules(k, v as never), (k) => tGroup(k as Parameters<typeof tGroup>[0]), options),
        [tModules, tGroup, options],
    );
}

/** The book in the URL, else the one the server chose. */
function useSelectedBook(initialBookId: string | null): string | null {
    const { state } = useFilters();
    return state.book?.[0] ?? initialBookId;
}

export function LedgerClient(props: Props) {
    const { books, initialBookId, initialPeriods, initialTrial, serverFilters } = props;
    const bookId = serverFilters.book ?? initialBookId;
    const options = useMemo<LedgerFilterOptions>(
        () => ({ books, periods: initialPeriods, currencies: (initialTrial?.currencies ?? []).map((c) => c.currency) }),
        [books, initialPeriods, initialTrial],
    );
    const seedDefs = useFilterDefs(options);
    const filterCtx = useFilterContext(seedDefs, [...ERP_LEDGER_FILTER_KEYS], { serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <LedgerInner {...props} initialBookId={bookId} />
        </FilterProvider>
    );
}

function LedgerInner({ books, initialBookId, initialPeriods, initialTrial, initialPath, initialRefusal, can }: Props) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const push = useGuardedPush();
    const { tenantSlug } = useTenantContext();
    const { state, hasActive, search } = useFilters();
    const bookId = useSelectedBook(initialBookId);
    const from = state.from?.[0] ?? null;
    const to = state.to?.[0] ?? null;

    const bookRead = useTenantSWR<{ periods: Array<{ periodCode: string }> }>(bookId ? `/erp/books/${bookId}` : null, {
        fallbackData: bookId === initialBookId ? { periods: initialPeriods.map((periodCode) => ({ periodCode })) } : undefined,
    });
    const periods = useMemo(() => (bookRead.data?.periods ?? []).map((p) => p.periodCode), [bookRead.data]);

    const path = bookId ? trialBalancePath(bookId, { from, to }) : null;
    const usesInitial = path !== null && path === initialPath;
    const trialRead = useTenantSWR<TrialBalanceWire>(path, { fallbackData: usesInitial && initialTrial ? initialTrial : undefined });
    const trial = trialRead.data ?? null;
    const readError = trialRead.error;
    const refusal = usesInitial && !trial ? initialRefusal : readError instanceof ApiClientError ? reasonCodeOf(readError) : null;

    const currencies = useMemo(() => (trial?.currencies ?? []).map((c) => c.currency), [trial]);
    const asked = state.currency?.[0];
    const section: TrialSection | null = trial?.currencies.find((c) => c.currency === asked) ?? trial?.currencies[0] ?? null;
    const currency = section?.currency ?? 'EUR';

    const filterDefs = useFilterDefs(useMemo(() => ({ books, periods, currencies }), [books, periods, currencies]));
    const term = search.trim().toLowerCase();
    const rows = useMemo(() => {
        const all = section?.rows ?? [];
        if (!term) return all;
        return all.filter((r) => r.code.toLowerCase().includes(term) || r.label.toLowerCase().includes(term));
    }, [section, term]);

    const amount = (text: string) => ledgerAmountText(text, currency, locale);
    const columns = useMemo(
        () =>
            createColumns<TrialRow>([
                {
                    id: 'code',
                    header: t('erp.ledger.colCode'),
                    accessorFn: (r) => r.code,
                    cell: ({ row }) => <span className="font-mono tabular-nums">{row.original.code}</span>,
                },
                {
                    id: 'account',
                    header: t('erp.ledger.colAccount'),
                    accessorFn: (r) => r.label,
                    cell: ({ row }) => <span className="font-medium text-content-default">{row.original.label}</span>,
                },
                ...(
                    [
                        ['openingDebit', 'colOpeningDebit'],
                        ['openingCredit', 'colOpeningCredit'],
                        ['debit', 'colDebit'],
                        ['credit', 'colCredit'],
                        ['closingDebit', 'colClosingDebit'],
                        ['closingCredit', 'colClosingCredit'],
                    ] as const
                ).map(([field, label]) => ({
                    id: field,
                    header: t(`erp.ledger.${label}`),
                    accessorFn: (r: TrialRow) => r[field],
                    cell: ({ row }: { row: { original: TrialRow } }) => (
                        <span className="whitespace-nowrap tabular-nums">{amount(row.original[field])}</span>
                    ),
                })),
            ]),
        // eslint-disable-next-line react-hooks/exhaustive-deps -- amount reads only currency and locale
        [t, currency, locale],
    );

    const windowText = trial?.window ? t('erp.ledger.window', { from: trial.window.from, to: trial.window.to }) : null;
    const totals = section?.totals ?? null;
    const kpis = totals ? (
        <div className="grid grid-cols-2 gap-default md:grid-cols-4" id="erp-ledger-kpis">
            <KPIStat size="sm" label={t('erp.ledger.kpiOpening')} value={amount(totals.openingDebit)} data-testid="erp-ledger-kpi-opening" />
            <KPIStat size="sm" label={t('erp.ledger.kpiDebit')} value={amount(totals.debit)} data-testid="erp-ledger-kpi-debit" />
            <KPIStat size="sm" label={t('erp.ledger.kpiCredit')} value={amount(totals.credit)} data-testid="erp-ledger-kpi-credit" />
            <KPIStat
                size="sm"
                label={t('erp.ledger.kpiState')}
                data-testid="erp-ledger-kpi-state"
                value={
                    <StatusBadge variant={section?.balanced ? 'success' : 'error'}>
                        {section?.balanced ? t('erp.ledger.balanced') : t('erp.ledger.unbalanced')}
                    </StatusBadge>
                }
            />
        </div>
    ) : undefined;

    const banner =
        refusal || readError || !can.postingActive ? (
            <div className="space-y-default">
                {!can.postingActive && (
                    <InlineNotice variant="warning" id="erp-ledger-posting-paused">
                        {t('erp.ledger.postingPaused')}
                    </InlineNotice>
                )}
                {(refusal || readError) && (
                    <InlineNotice variant="error" id="erp-ledger-error">
                        {refusal === 'ERP_REPORT_TOO_LARGE' ? t('erp.ledger.tooLarge') : t('erp.ledger.loadFailed')}
                    </InlineNotice>
                )}
            </div>
        ) : undefined;

    const filtered = hasActive || Boolean(term);
    const empty = !bookId
        ? { title: t('erp.ledger.noBooks'), description: t('erp.ledger.noBooksDesc') }
        : trial && trial.window === null
          ? { title: t('erp.ledger.noPeriods'), description: t('erp.ledger.noPeriodsDesc') }
          : filtered && (section?.rows.length ?? 0) > 0
            ? { title: t('erp.ledger.emptyMatchingTitle'), description: t('erp.ledger.emptyMatchingDesc') }
            : { title: t('erp.ledger.noPostings'), description: t('erp.ledger.noPostingsDesc') };

    const windowQuery = trial?.window ? `from=${trial.window.from}&to=${trial.window.to}` : '';
    return (
        <EntityListPage<TrialRow>
            header={{
                title: t('erp.ledger.title'),
                description: windowText ? `${t('erp.ledger.description')} · ${windowText}` : t('erp.ledger.description'),
                actions: (
                    <Link
                        href={`/t/${tenantSlug}/erp/journals${bookId ? `?book=${bookId}` : ''}`}
                        prefetch={false}
                        className={buttonVariants({ variant: 'secondary' })}
                        id="erp-ledger-open-journals"
                    >
                        {t('erp.ledger.openJournals')}
                    </Link>
                ),
            }}
            kpis={kpis}
            banner={banner}
            filters={{ defs: filterDefs, searchId: 'erp-ledger-search', searchPlaceholder: t('erp.ledger.searchPlaceholder') }}
            table={{
                data: rows,
                columns,
                loading: trialRead.isLoading && !trial,
                getRowId: (r) => r.accountId,
                selectionEnabled: false,
                onRowClick: (row) => push(`/t/${tenantSlug}/erp/ledger/accounts/${row.original.accountId}?${windowQuery}`),
                'data-testid': 'erp-ledger-table',
                resourceName: (plural) => (plural ? t('erp.ledger.resourcePlural') : t('erp.ledger.resourceSingular')),
                emptyState: <EmptyState icon={Receipt2} title={empty.title} description={empty.description} />,
            }}
        />
    );
}

function reasonCodeOf(err: ApiClientError): string | null {
    const details = err.details as { reason?: unknown } | undefined;
    return typeof details?.reason === 'string' ? details.reason : 'READ_FAILED';
}
