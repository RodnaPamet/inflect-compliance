'use client';

/**
 * One sales figure's records (Inflect Business P11.2): the rows the figure
 * counts, read from the API with the report's own query, so the drill-down
 * sums to the headline; the same rows as CSV, with the same permission; the
 * list where they are worked, when there is one; and how the figure is
 * counted, from the metric dictionary. What is unpaid and received on an
 * invoice is finance's: anybody else reads whether it is paid, partly paid or
 * unpaid.
 */
import { useCallback, useMemo } from 'react';
import Link from 'next/link';
import { useLocale } from 'next-intl';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { X } from 'lucide-react';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { DataTable, createColumns, type TableRowData } from '@/components/ui/table';
import { Heading } from '@/components/ui/typography';
import { CRM_SALES_METRIC_DICTIONARY, type CrmInvoiceMetricStanding, type CrmSalesMetricId } from '@/lib/crm/sales-metrics';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import type { CrmPage } from '../_shared/crm-ui';
import { LoadMoreFooter } from '../_shared/LoadMoreFooter';
import { useCrmList } from '../_shared/use-crm-list';
import { useCrmHref, useCrmT, useMemberName } from '../_shared/use-crm-ui';
import { formatDealAmount } from '../deals/deal-ui';
import { formatQuoteMinor } from '../quotes/quote-ui';
import {
    dealLinkOf,
    exportPath,
    listLinkOf,
    recordsKindOf,
    recordsPageAfter,
    recordsPath,
    roundDays,
    type CrmMetricAcceptanceRecordRow,
    type CrmMetricDealRecordRow,
    type CrmMetricInvoiceRecordRow,
    type CrmMetricTaskRecordRow,
    type CrmReportQuery,
    type CrmSalesReportRow,
} from './report-ui';

const STANDING_VARIANT: Record<CrmInvoiceMetricStanding, StatusBadgeVariant> = {
    OUTSTANDING: 'warning',
    PAID: 'success',
    VOID: 'neutral',
    NOT_OBSERVED: 'info',
    STALE: 'info',
};

const PAYMENT_VARIANT: Record<'UNPAID' | 'PARTIAL' | 'PAID', StatusBadgeVariant> = { UNPAID: 'warning', PARTIAL: 'info', PAID: 'success' };

/** Whether an invoice is paid, for a reader who is given no amount: void first, then what the latest reading says, stale or not. */
function PaymentState({ row }: { row: CrmMetricInvoiceRecordRow }) {
    const t = useCrmT();
    const read = row.standing !== 'VOID' && row.payment !== 'NOT_OBSERVED' ? row.payment : null;
    return (
        <span className="flex flex-wrap items-center gap-compact">
            <StatusBadge variant={read ? PAYMENT_VARIANT[read] : STANDING_VARIANT[row.standing]} size="sm">
                {read ? t(`crm.finance.standing.payment.${read}`) : t(`crm.reports.standing.${row.standing}`)}
            </StatusBadge>
            {read && row.standing === 'STALE' && <span className="text-content-muted">{t('crm.reports.standing.STALE')}</span>}
        </span>
    );
}

/** A page the server has not read: the first page is always fetched for the figure's own query. */
const NO_INITIAL = { path: '', page: { items: [], nextCursor: null } };

function useRecords<T extends TableRowData>(metricId: CrmSalesMetricId, query: CrmReportQuery) {
    const path = recordsPath(metricId, query);
    const pageAfter = useCallback((cursor: string) => recordsPageAfter(metricId, query, cursor), [metricId, query]);
    return useCrmList<T>(path, pageAfter, NO_INITIAL as { path: string; page: CrmPage<T> });
}

function RecordsTable<T extends TableRowData>({
    metricId,
    query,
    columns,
    getRowId,
}: {
    metricId: CrmSalesMetricId;
    query: CrmReportQuery;
    columns: ReturnType<typeof createColumns<T>>;
    getRowId: (row: T) => string;
}) {
    const t = useCrmT();
    const list = useRecords<T>(metricId, query);
    return (
        <div className="space-y-default">
            {list.failed && (
                <InlineNotice variant="error" id="crm-report-records-error">
                    {t('crm.common.loadFailed')}
                </InlineNotice>
            )}
            <DataTable<T>
                data={list.rows}
                columns={columns}
                getRowId={getRowId}
                loading={list.loading}
                data-testid="crm-report-records-table"
                resourceName={(plural) => (plural ? t('crm.reports.recordsPlural') : t('crm.reports.recordsSingular'))}
                emptyState={<EmptyState title={t('crm.reports.recordsEmptyTitle')} description={t('crm.reports.recordsEmptyDesc')} />}
            />
            <LoadMoreFooter list={list} id="crm-report-records-more" />
        </div>
    );
}

function DealRecords({ metricId, query }: { metricId: CrmSalesMetricId; query: CrmReportQuery }) {
    const t = useCrmT();
    const href = useCrmHref();
    const locale = useLocale();
    const memberName = useMemberName(t('crm.common.unknownMember'));
    const columns = useMemo(
        () =>
            createColumns<CrmMetricDealRecordRow>([
                {
                    id: 'title',
                    header: t('crm.reports.col.deal'),
                    accessorFn: (r) => r.title,
                    cell: ({ row }) => (
                        <Link href={href(dealLinkOf(row.original.pipelineId, row.original.id))} prefetch={false} className="font-medium text-content-default hover:underline">
                            {row.original.title}
                        </Link>
                    ),
                },
                { id: 'account', header: t('crm.reports.col.account'), accessorFn: (r) => r.accountName },
                {
                    id: 'stage',
                    header: t('crm.reports.col.stage'),
                    accessorFn: (r) => r.stageName,
                    cell: ({ row }) =>
                        row.original.stageKind === 'OPEN' ? (
                            <span>{row.original.stageName}</span>
                        ) : (
                            <StatusBadge variant={row.original.stageKind === 'WON' ? 'success' : 'neutral'} size="sm">
                                {row.original.stageName}
                            </StatusBadge>
                        ),
                },
                {
                    id: 'amount',
                    header: t('crm.reports.col.amount'),
                    accessorFn: (r) => r.amountMinor,
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap tabular-nums">{formatDealAmount(row.original.amount, row.original.currency, locale)}</span>
                    ),
                },
                {
                    id: 'owner',
                    header: t('crm.reports.col.owner'),
                    accessorFn: (r) => r.ownerUserId,
                    cell: ({ row }) => <span className="text-content-muted">{memberName(row.original.ownerUserId) ?? t('crm.reports.nobody')}</span>,
                },
                metricId === 'closed_win_rate'
                    ? {
                          id: 'closed',
                          header: t('crm.reports.col.closed'),
                          accessorFn: (r: CrmMetricDealRecordRow) => r.closedAt,
                          cell: ({ row }: { row: { original: CrmMetricDealRecordRow } }) => (
                              <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.closedAt)}</span>
                          ),
                      }
                    : {
                          id: 'age',
                          header: t('crm.reports.col.inStage'),
                          accessorFn: (r: CrmMetricDealRecordRow) => r.stageAgeDays,
                          cell: ({ row }: { row: { original: CrmMetricDealRecordRow } }) => (
                              <span className="whitespace-nowrap tabular-nums text-content-muted">
                                  {t('crm.reports.days', { count: roundDays(row.original.stageAgeDays) })}
                              </span>
                          ),
                      },
            ]),
        [t, href, locale, memberName, metricId],
    );
    return <RecordsTable metricId={metricId} query={query} columns={columns} getRowId={(r) => r.id} />;
}

function TaskRecords({ metricId, query }: { metricId: CrmSalesMetricId; query: CrmReportQuery }) {
    const t = useCrmT();
    const href = useCrmHref();
    const memberName = useMemberName(t('crm.common.unknownMember'));
    const columns = useMemo(
        () =>
            createColumns<CrmMetricTaskRecordRow>([
                {
                    id: 'title',
                    header: t('crm.reports.col.task'),
                    accessorFn: (r) => r.title,
                    cell: ({ row }) => (
                        <Link
                            href={href(`crm/tasks?${new URLSearchParams({ when: 'overdue', task: row.original.id }).toString()}`)}
                            prefetch={false}
                            className="font-medium text-content-default hover:underline"
                        >
                            {row.original.title}
                        </Link>
                    ),
                },
                { id: 'account', header: t('crm.reports.col.account'), accessorFn: (r) => r.accountName },
                {
                    id: 'assignee',
                    header: t('crm.reports.col.assignee'),
                    accessorFn: (r) => r.assigneeUserId,
                    cell: ({ row }) => <span className="text-content-muted">{memberName(row.original.assigneeUserId) ?? t('crm.reports.nobody')}</span>,
                },
                {
                    id: 'due',
                    header: t('crm.reports.col.due'),
                    accessorFn: (r) => r.dueAt,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDateTime(row.original.dueAt)}</span>,
                },
            ]),
        [t, href, memberName],
    );
    return <RecordsTable metricId={metricId} query={query} columns={columns} getRowId={(r) => r.id} />;
}

function AcceptanceRecords({ metricId, query }: { metricId: CrmSalesMetricId; query: CrmReportQuery }) {
    const t = useCrmT();
    const href = useCrmHref();
    const locale = useLocale();
    const columns = useMemo(
        () =>
            createColumns<CrmMetricAcceptanceRecordRow>([
                {
                    id: 'quote',
                    header: t('crm.reports.col.quote'),
                    accessorFn: (r) => r.quoteNumber,
                    cell: ({ row }) => (
                        <Link href={href(`crm/quotes/${row.original.quoteId}`)} prefetch={false} className="font-medium text-content-default hover:underline">
                            {t('crm.reports.quoteRevision', { reference: row.original.quoteReference, revision: row.original.revisionNumber })}
                        </Link>
                    ),
                },
                { id: 'deal', header: t('crm.reports.col.deal'), accessorFn: (r) => r.dealTitle },
                { id: 'account', header: t('crm.reports.col.account'), accessorFn: (r) => r.accountName },
                {
                    id: 'gross',
                    header: t('crm.reports.col.gross'),
                    accessorFn: (r) => r.grossMinor,
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap tabular-nums">{formatQuoteMinor(row.original.grossMinor, row.original.currency, locale)}</span>
                    ),
                },
                {
                    id: 'recorded',
                    header: t('crm.reports.col.recorded'),
                    accessorFn: (r) => r.recordedAt,
                    cell: ({ row }) => (
                        <span className="flex flex-wrap items-center gap-compact whitespace-nowrap text-content-muted">
                            {formatDateTime(row.original.recordedAt)}
                            {row.original.late && (
                                <StatusBadge variant="info" size="sm">
                                    {t('crm.reports.lateBadge')}
                                </StatusBadge>
                            )}
                        </span>
                    ),
                },
            ]),
        [t, href, locale],
    );
    return <RecordsTable metricId={metricId} query={query} columns={columns} getRowId={(r) => r.revisionId} />;
}

function InvoiceRecords({
    metricId,
    query,
    reviewsFinance,
    amountsWithheld,
}: {
    metricId: CrmSalesMetricId;
    query: CrmReportQuery;
    reviewsFinance: boolean;
    amountsWithheld: boolean;
}) {
    const t = useCrmT();
    const href = useCrmHref();
    const locale = useLocale();
    const columns = useMemo(
        () =>
            createColumns<CrmMetricInvoiceRecordRow>([
                {
                    id: 'quote',
                    header: t('crm.reports.col.quote'),
                    accessorFn: (r) => r.quoteNumber,
                    cell: ({ row }) => {
                        const label = t('crm.reports.quoteRevision', { reference: row.original.quoteReference, revision: row.original.revisionNumber });
                        return reviewsFinance ? (
                            <Link href={href(`crm/finance?intent=${row.original.intentId}`)} prefetch={false} className="font-medium text-content-default hover:underline">
                                {label}
                            </Link>
                        ) : (
                            <span className="font-medium text-content-default">{label}</span>
                        );
                    },
                },
                {
                    id: 'gross',
                    header: t('crm.reports.col.gross'),
                    accessorFn: (r) => r.grossMinor,
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap tabular-nums">{formatQuoteMinor(row.original.grossMinor, row.original.currency, locale)}</span>
                    ),
                },
                {
                    id: 'standing',
                    header: t('crm.reports.col.standing'),
                    accessorFn: (r) => r.standing,
                    cell: ({ row }) =>
                        amountsWithheld ? (
                            <PaymentState row={row.original} />
                        ) : (
                            <StatusBadge variant={STANDING_VARIANT[row.original.standing]} size="sm">
                                {t(`crm.reports.standing.${row.original.standing}`)}
                            </StatusBadge>
                        ),
                },
                ...(amountsWithheld
                    ? []
                    : [
                        {
                            id: 'unpaid',
                            header: t('crm.reports.col.unpaid'),
                            accessorFn: (r: CrmMetricInvoiceRecordRow) => r.unpaidMinor,
                            cell: ({ row }: { row: { original: CrmMetricInvoiceRecordRow } }) => (
                                <span className="whitespace-nowrap tabular-nums text-content-muted">
                                    {row.original.unpaidMinor === null ? t('crm.reports.notRead') : formatQuoteMinor(row.original.unpaidMinor, row.original.currency, locale)}
                                </span>
                            ),
                        },
                        {
                            id: 'settled',
                            header: t('crm.reports.col.received'),
                            accessorFn: (r: CrmMetricInvoiceRecordRow) => r.settledMinor,
                            cell: ({ row }: { row: { original: CrmMetricInvoiceRecordRow } }) => (
                                <span className="whitespace-nowrap tabular-nums text-content-muted">
                                    {row.original.settledMinor === null ? t('crm.reports.notRead') : formatQuoteMinor(row.original.settledMinor, row.original.currency, locale)}
                                </span>
                            ),
                        },
                      ]),
                {
                    id: 'reading',
                    header: t('crm.reports.col.reading'),
                    accessorFn: (r) => r.readingAsOf,
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap text-content-muted">
                            {row.original.readingAsOf ? formatDateTime(row.original.readingAsOf) : t('crm.reports.notRead')}
                        </span>
                    ),
                },
            ]),
        [t, href, locale, reviewsFinance, amountsWithheld],
    );
    return (
        <div className="space-y-default">
            {amountsWithheld && (
                <p className="text-sm text-content-muted" id="crm-report-records-withheld">
                    {t('crm.common.financeSeesAmounts')}
                </p>
            )}
            <RecordsTable metricId={metricId} query={query} columns={columns} getRowId={(r) => r.intentId} />
        </div>
    );
}

/** How a figure is counted, from its dictionary entry: the words people read, never a second definition. */
function HowCounted({ metricId }: { metricId: CrmSalesMetricId }) {
    const t = useCrmT();
    const d = CRM_SALES_METRIC_DICTIONARY[metricId];
    const rows: Array<[string, string]> = [
        [t('crm.reports.how.timeBasis'), t(`crm.reports.how.timeBasisValue.${d.timeBasis}`)],
        [t('crm.reports.how.denominator'), d.denominator ? t(`crm.reports.how.denominatorValue.${d.denominator}`) : t('crm.reports.how.noDenominator')],
        [t('crm.reports.how.exclusions'), d.exclusions.map((e) => t(`crm.reports.how.exclusion.${e}`)).join(' · ')],
        [t('crm.reports.how.freshness'), t(`crm.reports.how.freshnessValue.${d.freshness}`)],
        [t('crm.reports.how.cash'), t(`crm.reports.how.cashValue.${d.cash}`)],
        ...(d.amounts === 'FINANCE_ONLY' ? [[t('crm.reports.how.amounts'), t('crm.reports.how.amountsValue.FINANCE_ONLY')] as [string, string]] : []),
        [t('crm.reports.how.reopening'), t(`crm.reports.how.reopeningValue.${d.reopening}`)],
        [t('crm.reports.how.lateEvents'), t(`crm.reports.how.lateEventsValue.${d.lateEvents}`)],
        [t('crm.reports.how.owner'), t(`crm.reports.how.ownerValue.${d.owner}`)],
    ];
    return (
        <Accordion type="single" collapsible>
            <AccordionItem value="how" density="compact">
                <AccordionTrigger size="sm" id="crm-report-how">
                    {t('crm.reports.how.title')}
                </AccordionTrigger>
                <AccordionContent size="sm">
                    <dl className="grid grid-cols-1 gap-x-default gap-y-tight pt-tight text-sm sm:grid-cols-[max-content_1fr]">
                        {rows.map(([term, value]) => (
                            <div key={term} className="contents">
                                <dt className="text-content-muted">{term}</dt>
                                <dd>{value}</dd>
                            </div>
                        ))}
                    </dl>
                </AccordionContent>
            </AccordionItem>
        </Accordion>
    );
}

export function MetricRecords({
    metricId,
    query,
    report,
    reviewsFinance,
    onClose,
}: {
    metricId: CrmSalesMetricId;
    query: CrmReportQuery;
    report: CrmSalesReportRow;
    reviewsFinance: boolean;
    onClose: () => void;
}) {
    const t = useCrmT();
    const href = useCrmHref();
    const apiUrl = useTenantApiUrl();
    const kind = recordsKindOf(metricId);
    const listLink = listLinkOf(metricId, report);
    return (
        <Card density="compact" id="crm-report-records" className="space-y-default">
            <div className="flex flex-wrap items-start justify-between gap-default">
                <Heading level={2}>{t('crm.reports.recordsOf', { title: t(`crm.reports.metric.${metricId}.title`) })}</Heading>
                <div className="flex flex-wrap gap-compact">
                    {listLink && (
                        <Link href={href(listLink)} prefetch={false} className={buttonVariants({ variant: 'secondary', size: 'sm' })} id="crm-report-records-list">
                            {t(`crm.reports.listLink.${kind}`)}
                        </Link>
                    )}
                    <a href={apiUrl(exportPath(metricId, query))} download className={buttonVariants({ variant: 'secondary', size: 'sm' })} id="crm-report-records-export">
                        {t('crm.reports.export')}
                    </a>
                    <Button variant="secondary" size="sm" icon={<X />} onClick={onClose} id="crm-report-records-close">
                        {t('crm.reports.closeRecords')}
                    </Button>
                </div>
            </div>
            {kind === 'DEALS' && <DealRecords metricId={metricId} query={query} />}
            {kind === 'TASKS' && <TaskRecords metricId={metricId} query={query} />}
            {kind === 'ACCEPTANCES' && <AcceptanceRecords metricId={metricId} query={query} />}
            {kind === 'INVOICES' && <InvoiceRecords metricId={metricId} query={query} reviewsFinance={reviewsFinance} amountsWithheld={report.metrics.outstanding_invoices.amounts === 'FINANCE_ONLY'} />}
            <HowCounted metricId={metricId} />
        </Card>
    );
}
