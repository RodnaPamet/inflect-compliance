'use client';

/**
 * The six figures of CRM's sales report (Inflect Business P11.2), one card
 * each, as the metric dictionary defines them. Money is per currency, EUR
 * first, never converted; won and accepted value say they are not money
 * received. A figure that cannot stand says why (nothing to divide by, a
 * balance never read or older than a day, more records than a report reads)
 * instead of showing a zero, and gives what is known beside it. What is owed
 * and received is finance's: anybody else sees how many invoices are paid,
 * partly paid and unpaid. Each card opens the records it counts.
 */
import type { ReactNode } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InlineNotice } from '@/components/ui/inline-notice';
import { KPIStat } from '@/components/ui/metric';
import { ProgressBar } from '@/components/ui/progress-bar';
import { StatusBreakdown } from '@/components/ui/status-breakdown';
import { InfoTooltip } from '@/components/ui/tooltip';
import { Heading } from '@/components/ui/typography';
import { CRM_IDLE_DEAL_DAYS, CRM_SALES_METRIC_IDS, type CrmSalesMetricId } from '@/lib/crm/sales-metrics';
import { useCrmT } from '../_shared/use-crm-ui';
import { MoneyTotals } from '../deals/PipelineTotals';
import { formatShare, roundDays, type CrmSalesReportRow } from './report-ui';

type Metrics = CrmSalesReportRow['metrics'];

function Label({ children }: { children: ReactNode }) {
    return <p className="text-xs font-medium uppercase tracking-wide text-content-muted">{children}</p>;
}

function Muted({ children, id }: { children: ReactNode; id?: string }) {
    return (
        <p id={id} className="text-sm text-content-muted">
            {children}
        </p>
    );
}

function OpenValue({ m }: { m: Metrics['open_value'] }) {
    const t = useCrmT();
    return (
        <div className="space-y-tight">
            <MoneyTotals totals={m.totals} empty={t('crm.reports.openValue.none')} idPrefix="crm-report-open-value" />
            <Muted>{t('crm.reports.notCash')}</Muted>
        </div>
    );
}

function WinRate({ m }: { m: Metrics['closed_win_rate'] }) {
    const t = useCrmT();
    const locale = useLocale();
    return (
        <div className="space-y-default">
            {m.rateBp === null ? (
                <Muted id="crm-report-win-rate-value">{t('crm.reports.winRate.notAssessed')}</Muted>
            ) : (
                <div className="space-y-tight">
                    <KPIStat
                        id="crm-report-win-rate-value"
                        label={t('crm.reports.winRate.label')}
                        value={formatShare(m.rateBp, locale)}
                        description={t('crm.reports.winRate.counts', { won: m.won, closed: m.closed })}
                    />
                    <ProgressBar value={m.won} max={m.closed} size="sm" variant="success" aria-label={t('crm.reports.winRate.bar')} />
                </div>
            )}
            {m.byCurrency.length > 1 && (
                <ul className="space-y-tight text-sm" aria-label={t('crm.reports.winRate.byCurrency')}>
                    {m.byCurrency.map((c) => (
                        <li key={c.currency} id={`crm-report-win-rate-${c.currency}`} className="flex flex-wrap gap-x-2">
                            <span className="font-medium">{c.currency}</span>
                            <span className="tabular-nums">{formatShare(c.rateBp, locale)}</span>
                            <span className="text-content-muted">{t('crm.reports.winRate.counts', { won: c.won, closed: c.won + c.lost })}</span>
                        </li>
                    ))}
                </ul>
            )}
            <div className="space-y-tight">
                <Label>{t('crm.reports.winRate.wonValue')}</Label>
                <MoneyTotals totals={m.wonTotals} empty={t('crm.reports.winRate.noneWon')} idPrefix="crm-report-won" />
                <Muted>{t('crm.reports.notCash')}</Muted>
            </div>
            {(m.reopened > 0 || m.corrections > 0) && (
                <Muted id="crm-report-win-rate-changes">{t('crm.reports.winRate.changes', { reopened: m.reopened, corrections: m.corrections })}</Muted>
            )}
        </div>
    );
}

function StageAge({ m }: { m: Metrics['stage_age'] }) {
    const t = useCrmT();
    if (m.state === 'UNAVAILABLE') {
        return (
            <InlineNotice variant="warning" id="crm-report-stage-age-unavailable">
                {t('crm.reports.unavailable.TOO_MANY_RECORDS')}
            </InlineNotice>
        );
    }
    if (m.medianDays === null) return <Muted id="crm-report-stage-age-value">{t('crm.reports.stageAge.none')}</Muted>;
    return (
        <div className="space-y-default">
            <KPIStat
                id="crm-report-stage-age-value"
                label={t('crm.reports.stageAge.label')}
                value={t('crm.reports.days', { count: roundDays(m.medianDays) })}
                description={t('crm.reports.stageAge.median', { count: m.count })}
            />
            <Muted id="crm-report-stage-age-idle">{t('crm.reports.stageAge.idle', { count: m.idle, days: CRM_IDLE_DEAL_DAYS })}</Muted>
            <StatusBreakdown
                size="sm"
                ariaLabel={t('crm.reports.stageAge.openByStage')}
                items={m.stages.map((s) => ({ id: s.stageId, label: s.name, value: s.count, variant: 'brand' as const }))}
            />
            <ul className="space-y-tight text-sm" aria-label={t('crm.reports.stageAge.byStage')}>
                {m.stages.map((s) => (
                    <li key={s.stageId} className="flex flex-wrap justify-between gap-x-2">
                        <span>{s.name}</span>
                        <span className="tabular-nums text-content-muted">
                            {s.medianDays === null
                                ? t('crm.reports.stageAge.stageEmpty')
                                : t('crm.reports.stageAge.stage', { days: roundDays(s.medianDays) })}
                        </span>
                    </li>
                ))}
            </ul>
        </div>
    );
}

function OverdueTasks({ m }: { m: Metrics['overdue_tasks'] }) {
    const t = useCrmT();
    const locale = useLocale();
    return (
        <KPIStat
            id="crm-report-overdue-value"
            label={t('crm.reports.overdue.label')}
            value={m.overdue}
            tone={m.overdue > 0 ? 'attention' : 'default'}
            description={
                m.shareBp === null
                    ? t('crm.reports.overdue.noneOpen')
                    : t('crm.reports.overdue.ofOpen', { open: m.open, share: formatShare(m.shareBp, locale) })
            }
        />
    );
}

function AcceptedValue({ m }: { m: Metrics['accepted_value'] }) {
    const t = useCrmT();
    return (
        <div className="space-y-tight">
            <MoneyTotals totals={m.totals} empty={t('crm.reports.accepted.none')} idPrefix="crm-report-accepted" />
            <Muted>{t('crm.reports.notCash')}</Muted>
            {m.late > 0 && <Muted id="crm-report-accepted-late">{t('crm.reports.accepted.late', { count: m.late })}</Muted>}
        </div>
    );
}

/** The issued invoices by payment state, for a reader who is given no amount. */
function InvoicesByPayment({ m }: { m: Metrics['outstanding_invoices'] }) {
    const t = useCrmT();
    if (m.reason === 'TOO_MANY_RECORDS') {
        return (
            <InlineNotice variant="warning" id="crm-report-outstanding-unavailable">
                {t('crm.reports.unavailable.TOO_MANY_RECORDS')}
            </InlineNotice>
        );
    }
    return (
        <div className="space-y-default" id="crm-report-outstanding-by-payment">
            <StatusBreakdown
                size="sm"
                ariaLabel={t('crm.reports.outstanding.byPayment')}
                items={[
                    { id: 'paid', label: t('crm.finance.standing.payment.PAID'), value: m.paid, variant: 'success' as const },
                    { id: 'partly-paid', label: t('crm.finance.standing.payment.PARTIAL'), value: m.partlyPaid, variant: 'info' as const },
                    { id: 'unpaid', label: t('crm.finance.standing.payment.UNPAID'), value: m.unpaid, variant: 'warning' as const },
                    { id: 'not-observed', label: t('crm.reports.standing.NOT_OBSERVED'), value: m.notObserved.count, variant: 'neutral' as const },
                    { id: 'stale', label: t('crm.reports.standing.STALE'), value: m.stale.count, variant: 'neutral' as const },
                    { id: 'voided', label: t('crm.reports.standing.VOID'), value: m.voided, variant: 'neutral' as const },
                ]}
            />
            <Muted id="crm-report-outstanding-withheld">{t('crm.common.financeSeesAmounts')}</Muted>
        </div>
    );
}

function OutstandingInvoices({ m }: { m: Metrics['outstanding_invoices'] }) {
    const t = useCrmT();
    if (m.issued === 0 && m.state !== 'UNAVAILABLE') return <Muted id="crm-report-outstanding-value">{t('crm.reports.outstanding.noneIssued')}</Muted>;
    if (m.outstanding === null || m.settled === null) return <InvoicesByPayment m={m} />;
    return (
        <div className="space-y-default">
            {m.state === 'UNAVAILABLE' && m.reason && (
                <InlineNotice variant="warning" id="crm-report-outstanding-unavailable">
                    {m.reason === 'BALANCE_NOT_OBSERVED'
                        ? t('crm.reports.unavailable.BALANCE_NOT_OBSERVED', { count: m.notObserved.count })
                        : m.reason === 'BALANCE_STALE'
                          ? t('crm.reports.unavailable.BALANCE_STALE', {
                                count: m.stale.count,
                                time: m.stale.oldestAsOf ? formatDateTime(m.stale.oldestAsOf) : '',
                            })
                          : t('crm.reports.unavailable.TOO_MANY_RECORDS')}
                </InlineNotice>
            )}
            {m.reason !== 'TOO_MANY_RECORDS' && (
                <>
                    <div className="space-y-tight">
                        <Label>{m.state === 'UNAVAILABLE' ? t('crm.reports.outstanding.knownOwed') : t('crm.reports.outstanding.owed')}</Label>
                        <MoneyTotals totals={m.outstanding} empty={t('crm.reports.outstanding.noneOwed')} idPrefix="crm-report-outstanding" />
                    </div>
                    <div className="space-y-tight">
                        <Label>{t('crm.reports.outstanding.received')}</Label>
                        <MoneyTotals totals={m.settled} empty={t('crm.reports.outstanding.noneReceived')} idPrefix="crm-report-received" />
                    </div>
                    <Muted id="crm-report-outstanding-counts">
                        {t('crm.reports.outstanding.counts', { issued: m.issued, paid: m.paid, voided: m.voided })}
                    </Muted>
                </>
            )}
        </div>
    );
}

function body(id: CrmSalesMetricId, m: Metrics) {
    switch (id) {
        case 'open_value':
            return <OpenValue m={m.open_value} />;
        case 'closed_win_rate':
            return <WinRate m={m.closed_win_rate} />;
        case 'stage_age':
            return <StageAge m={m.stage_age} />;
        case 'overdue_tasks':
            return <OverdueTasks m={m.overdue_tasks} />;
        case 'accepted_value':
            return <AcceptedValue m={m.accepted_value} />;
        case 'outstanding_invoices':
            return <OutstandingInvoices m={m.outstanding_invoices} />;
    }
}

/** What the figure is, as this reader is given it. */
function helpOf(id: CrmSalesMetricId, m: Metrics, t: ReturnType<typeof useCrmT>): string {
    if (id === 'outstanding_invoices' && m.outstanding_invoices.amounts === 'FINANCE_ONLY') return t('crm.reports.outstanding.helpByPayment');
    return t(`crm.reports.metric.${id}.help`);
}

function MetricCard({ id, report, open, onOpen }: { id: CrmSalesMetricId; report: CrmSalesReportRow; open: boolean; onOpen: () => void }) {
    const t = useCrmT();
    const tui = useTranslations('common.ui');
    const title = t(`crm.reports.metric.${id}.title`);
    const latest = report.metrics[id].freshness.sourceLatestAt;
    return (
        <Card density="compact" id={`crm-report-${id}`} className="flex flex-col gap-default">
            <div className="flex items-center gap-tight">
                <Heading level={3} as="h2" tone="muted">
                    {title}
                </Heading>
                <InfoTooltip
                    aria-label={tui('moreInfoAbout', { title })}
                    iconClassName="h-3.5 w-3.5"
                    content={<p>{helpOf(id, report.metrics, t)}</p>}
                />
            </div>
            <div className="flex-1">{body(id, report.metrics)}</div>
            <div className="flex flex-wrap items-center justify-between gap-tight border-t border-border-subtle pt-3">
                <span className="text-xs text-content-muted">
                    {latest ? t('crm.reports.latestChange', { time: formatDateTime(latest) }) : t('crm.reports.noRecords')}
                </span>
                <Button
                    variant="secondary"
                    size="sm"
                    id={`crm-report-${id}-records`}
                    aria-pressed={open}
                    aria-controls="crm-report-records"
                    onClick={onOpen}
                >
                    {t('crm.reports.records')}
                </Button>
            </div>
        </Card>
    );
}

export function MetricCards({
    report,
    open,
    onOpen,
    updating,
}: {
    report: CrmSalesReportRow;
    open: CrmSalesMetricId | null;
    onOpen: (id: CrmSalesMetricId) => void;
    updating: boolean;
}) {
    const t = useCrmT();
    return (
        <section aria-label={t('crm.reports.figures')} aria-busy={updating || undefined} className="grid grid-cols-1 gap-default md:grid-cols-2 xl:grid-cols-3">
            {CRM_SALES_METRIC_IDS.map((id) => (
                <MetricCard key={id} id={id} report={report} open={open === id} onOpen={() => onOpen(id)} />
            ))}
        </section>
    );
}
