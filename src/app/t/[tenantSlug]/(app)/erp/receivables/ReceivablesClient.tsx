'use client';

/**
 * Who owes the company what, and since when (Inflect Business P31): what is
 * owed by age, then every overdue document, the oldest first, with its last
 * reminder and what the law lets a business claim for the delay. A line opens
 * the calculation. Reminders are read one by one before any is sent, and no
 * e-mail leaves Inflect.
 */
import { useMemo, useState } from 'react';
import { formatDate } from '@inflect/ui/lib/format-date';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { OverflowAction, PrimaryAction } from '@/components/layout/PageActions';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { ApiClientError } from '@/lib/api-client';
import { isZeroAmount } from '@/lib/erp/bank-ui';
import { BAND_VARIANT, collectionPath, hasNoFigure, isTooLarge, sumText, type CollectionWire, type ReceivableWire } from '@/lib/erp/collection-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useErpT } from '../_shared/use-erp-ui';
import { AgingTotals } from './AgingTotals';
import { ERP_RECEIVABLE_FILTER_KEYS } from './filter-defs';
import { RatesSheet } from './RatesSheet';
import { ReceivableSheet } from './ReceivableSheet';
import { RecordRateModal } from './RecordRateModal';
import { ReviewRemindersModal } from './ReviewRemindersModal';
import { useReceivableFilters } from './use-receivable-filters';
import { useReceivableWords } from './use-receivable-words';

interface Props {
    books: Array<{ id: string; code: string; entityLabel: string; archived: boolean }>;
    initialBookId: string | null;
    initialCustomer: string | null;
    initialBand: string | null;
    today: string;
    serverFilters: Record<string, string>;
    collection: CollectionWire | null;
    userId: string;
}

const refusalOf = (err: unknown) => (err instanceof ApiClientError ? (err.details as { reason?: string } | undefined)?.reason ?? null : null);

export function ReceivablesClient(props: Props) {
    const t = useErpT();
    const { books, serverFilters, collection } = props;
    const defs = useReceivableFilters(books, collection?.customers);
    const filterCtx = useFilterContext(defs, [...ERP_RECEIVABLE_FILTER_KEYS], { serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <ReceivablesInner {...props} />
        </FilterProvider>
    );
}

function ReceivablesInner({ books, initialBookId, initialCustomer, initialBand, today, collection, userId }: Props) {
    const { t, halfYear, amount } = useReceivableWords();
    const { state, search, hasActive } = useFilters();
    const [openId, setOpenId] = useState<string | null>(null);
    const [reviewing, setReviewing] = useState(false);
    const [showingRates, setShowingRates] = useState(false);
    const [recordingFor, setRecordingFor] = useState<string | null>(null);

    const bookId = state.book?.[0] ?? initialBookId;
    const customer = state.customer?.[0] ?? null;
    const band = state.band?.[0] ?? null;
    const book = books.find((b) => b.id === bookId) ?? null;
    const asServed = bookId === initialBookId && customer === initialCustomer && band === initialBand;
    const read = useTenantSWR<CollectionWire>(bookId ? collectionPath(bookId, { customer, band }) : null, {
        fallbackData: asServed && collection ? collection : undefined,
    });
    const { mutate } = read;
    const data = read.data ?? null;
    const known = data?.customers ?? collection?.customers;
    const defs = useReceivableFilters(books, known);
    const nameOf = useMemo(() => new Map((known ?? []).map((c) => [c.id, c.name])), [known]);

    const term = search.trim().toLowerCase();
    const rows = useMemo(
        () => (data?.items ?? []).filter((i) => !term || (i.documentRef ?? '').toLowerCase().includes(term) || (nameOf.get(i.customerId) ?? '').toLowerCase().includes(term)),
        [data, term, nameOf],
    );

    const columns = useMemo(
        () =>
            createColumns<ReceivableWire>([
                {
                    id: 'document',
                    header: t('erp.receivables.col.document'),
                    accessorFn: (r) => r.documentRef ?? '',
                    cell: ({ row: { original: r } }) => (
                        <span className="flex flex-col">
                            <span className="font-medium text-content-emphasis">{r.documentRef ?? t('erp.receivables.withoutReference')}</span>
                            <span className="text-xs text-content-muted">{nameOf.get(r.customerId) ?? '—'}</span>
                        </span>
                    ),
                },
                {
                    id: 'due',
                    header: t('erp.receivables.col.due'),
                    accessorFn: (r) => r.dueDay,
                    cell: ({ row: { original: r } }) => (
                        <span className="flex flex-col items-start gap-tight whitespace-nowrap">
                            <span>{formatDate(r.dueDay)}</span>
                            <StatusBadge variant={BAND_VARIANT[r.band]}>{t('erp.receivables.daysLate', { count: r.daysLate })}</StatusBadge>
                        </span>
                    ),
                },
                {
                    id: 'owed',
                    header: t('erp.receivables.col.owed'),
                    accessorFn: (r) => Number(r.owed),
                    cell: ({ row: { original: r } }) => (
                        <span className="flex flex-col whitespace-nowrap tabular-nums">
                            <span className="text-content-emphasis">{amount(r.owed, r.currency)}</span>
                            {!isZeroAmount(r.disputed) && <span className="text-xs text-content-warning">{t('erp.receivables.ofWhichDisputed', { amount: amount(r.disputed, r.currency) })}</span>}
                        </span>
                    ),
                },
                {
                    id: 'charge',
                    header: t('erp.receivables.col.charge'),
                    accessorFn: (r) => Number(r.charge.interest ?? 0),
                    cell: ({ row: { original: { charge } } }) =>
                        charge.outcome === 'CALCULATED' && charge.interest !== null ? (
                            <span className="flex flex-col whitespace-nowrap tabular-nums">
                                <span>{amount(sumText(charge.interest, charge.cost ?? '0'), 'EUR')}</span>
                                <span className="text-xs text-content-muted">{t('erp.receivables.ofWhichInterest', { amount: amount(charge.interest, 'EUR') })}</span>
                            </span>
                        ) : (
                            <span className="text-content-muted">{hasNoFigure(charge.outcome) ? t(`erp.receivables.outcome.${charge.outcome}`) : '—'}</span>
                        ),
                },
                {
                    id: 'reminder',
                    header: t('erp.receivables.col.reminder'),
                    accessorFn: (r) => r.lastReminder?.at ?? '',
                    cell: ({ row: { original: { lastReminder: last } } }) =>
                        last ? (
                            <span className="flex flex-col">
                                <span>{t(`erp.receivables.stage.${last.stage}`)}</span>
                                <span className="text-xs text-content-muted">{t(`erp.receivables.reminderStatus.${last.status}`)}, {formatDate(last.at)}</span>
                            </span>
                        ) : (
                            <span className="text-content-muted">{t('erp.receivables.neverReminded')}</span>
                        ),
                },
            ]),
        [t, amount, nameOf],
    );

    const missing = data?.halfYearsWithoutRate ?? [];
    const mayRecordRate = Boolean(data?.can.recordRate);
    const mayRemind = Boolean(data?.can.remind) && !book?.archived;
    const banner = read.error ? (
        <InlineNotice variant="error" id="erp-receivables-error">
            {t(isTooLarge(refusalOf(read.error)) ? 'erp.receivables.tooLarge' : 'erp.receivables.loadFailed')}
        </InlineNotice>
    ) : data ? (
        <div className="space-y-default">
            {missing.length > 0 && (
                <InlineNotice variant="warning" id="erp-receivables-rate-missing">
                    <span className="flex flex-wrap items-center justify-between gap-compact">
                        <span>{t('erp.receivables.rateMissing', { halfYears: missing.map(halfYear).join(', ') })}</span>
                        {mayRecordRate && (
                            <Button variant="secondary" size="sm" id="erp-receivables-record-rate" onClick={() => setRecordingFor(missing[0])}>
                                {t('erp.receivables.rates.record')}
                            </Button>
                        )}
                    </span>
                </InlineNotice>
            )}
            <InlineNotice variant="info" id="erp-receivables-notice">
                {t('erp.receivables.notice')}
                {data.withoutDueDay > 0 && ` ${t('erp.receivables.withoutDueDay', { count: data.withoutDueDay })}`}
                {data.truncated && ` ${t('erp.receivables.truncated', { shown: data.items.length, count: data.overdueCount })}`}
            </InlineNotice>
        </div>
    ) : undefined;
    const empty = !bookId
        ? { title: t('erp.filings.noBooks'), description: t('erp.filings.noBooksDesc') }
        : hasActive || term
          ? { title: t('erp.receivables.emptyMatchingTitle'), description: t('erp.receivables.emptyMatchingDesc') }
          : { title: t('erp.receivables.emptyTitle'), description: t('erp.receivables.emptyDesc') };

    return (
        <EntityListPage<ReceivableWire>
            header={{
                title: t('erp.receivables.title'),
                description: t('erp.receivables.description', { day: formatDate(data?.asOfDay ?? today) }),
                actions: bookId ? (
                    <>
                        <OverflowAction label={t('erp.receivables.rates.title')} onSelect={() => setShowingRates(true)}>
                            <Button variant="secondary" id="erp-receivables-rates" onClick={() => setShowingRates(true)}>
                                {t('erp.receivables.rates.title')}
                            </Button>
                        </OverflowAction>
                        {mayRemind && (
                            <PrimaryAction>
                                <Button variant="primary" id="erp-receivables-review" onClick={() => setReviewing(true)}>
                                    {t('erp.receivables.review.action')}
                                </Button>
                            </PrimaryAction>
                        )}
                    </>
                ) : undefined,
            }}
            banner={banner}
            kpis={data ? <AgingTotals totals={data.totals} /> : undefined}
            filters={{ defs, searchId: 'erp-receivables-search', searchPlaceholder: t('erp.receivables.searchPlaceholder') }}
            table={{
                data: rows,
                columns,
                loading: Boolean(bookId) && !data && !read.error,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                onRowClick: ({ original }) => setOpenId(original.id),
                'data-testid': 'erp-receivables-table',
                resourceName: (plural) => t(plural ? 'erp.receivables.resourcePlural' : 'erp.receivables.resourceSingular'),
                emptyState: <EmptyState icon={BulletList} title={empty.title} description={empty.description} />,
            }}
        >
            {openId && (
                <ReceivableSheet
                    key={openId}
                    openItemId={openId}
                    today={today}
                    userId={userId}
                    canRecordRate={mayRecordRate}
                    archived={Boolean(book?.archived)}
                    onClose={() => setOpenId(null)}
                    onChanged={() => void mutate()}
                />
            )}
            {reviewing && bookId && <ReviewRemindersModal bookId={bookId} today={data?.asOfDay ?? today} onClose={() => setReviewing(false)} onChanged={() => void mutate()} />}
            {showingRates && <RatesSheet userId={userId} today={today} onClose={() => setShowingRates(false)} onChanged={() => void mutate()} />}
            {recordingFor && (
                <RecordRateModal
                    fromDay={recordingFor}
                    onClose={() => setRecordingFor(null)}
                    onDone={() => {
                        setRecordingFor(null);
                        void mutate();
                    }}
                />
            )}
        </EntityListPage>
    );
}
