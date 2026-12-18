'use client';

/**
 * What happened to a campaign's messages (Inflect Business P09.3b), read from
 * the report route once its audience is frozen. Every person in the frozen
 * audience is counted in exactly one bucket (left out at the freeze, waiting,
 * being handed over, taken with no result yet, delivered, bounced, not sent),
 * and the page says whether the buckets add up to the audience, as the server
 * decided. Then why messages were not sent, and what the simulated mail sink
 * reported, with the stops and withdrawals those reports caused.
 *
 * These are counts, never people: nothing is kept about one person's message
 * beyond what the sink reported, and no open or click is ever recorded.
 */
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Heading } from '@/components/ui/typography';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useCrmT } from '../../../_shared/use-crm-ui';
import {
    CRM_CAMPAIGN_OUTCOME_BUCKETS,
    campaignReportPath,
    pendingEventsOf,
    reportNotSentReasons,
    type CampaignReportWire,
} from '../../marketing-ui';
import { serverSentenceOf } from '../../use-marketing';
import { CampaignFigure } from './CampaignFigure';

export function CampaignResultsPanel({ campaignId }: { campaignId: string }) {
    const t = useCrmT();
    const read = useTenantSWR<CampaignReportWire>(campaignReportPath(campaignId));
    const report = read.data;

    return (
        <div className="space-y-section" id="crm-marketing-campaign-results">
            <section className="space-y-default" aria-labelledby="crm-marketing-campaign-results-title">
                <div className="flex flex-wrap items-center justify-between gap-compact">
                    <Heading level={3} id="crm-marketing-campaign-results-title">
                        {t('crm.marketing.campaign.results.title')}
                    </Heading>
                    <Button variant="secondary" size="sm" onClick={() => void read.mutate()} id="crm-marketing-campaign-results-reread">
                        {t('crm.marketing.campaign.results.readAgain')}
                    </Button>
                </div>
                <p className="text-sm text-content-muted">{t('crm.marketing.campaign.results.intro')}</p>
                {read.error && !report ? (
                    <InlineNotice variant="error" id="crm-marketing-campaign-results-error">
                        {serverSentenceOf(read.error) ?? t('crm.marketing.campaign.results.failed')}
                    </InlineNotice>
                ) : !report ? (
                    <p className="text-sm text-content-muted" aria-live="polite">
                        {t('crm.marketing.audience.reading')}
                    </p>
                ) : (
                    <OutcomeBuckets report={report} />
                )}
            </section>
            {report && <NotSentReasons report={report} />}
            {report && <SinkReports report={report} />}
        </div>
    );
}

function OutcomeBuckets({ report }: { report: CampaignReportWire }) {
    const t = useCrmT();
    return (
        <>
            <div className="grid grid-cols-2 gap-compact sm:grid-cols-4" id="crm-marketing-campaign-results-buckets">
                {CRM_CAMPAIGN_OUTCOME_BUCKETS.map((bucket) => (
                    <CampaignFigure
                        key={bucket}
                        id={`crm-marketing-campaign-results-${bucket}`}
                        label={t(`crm.marketing.campaign.results.bucket.${bucket}`)}
                        value={report.buckets[bucket]}
                    />
                ))}
            </div>
            {report.frozen === 0 ? (
                <p className="text-sm text-content-muted" id="crm-marketing-campaign-results-empty">
                    {t('crm.marketing.campaign.results.emptyAudience')}
                </p>
            ) : report.reconciles ? (
                <p className="text-sm text-content-muted" id="crm-marketing-campaign-results-reconciles">
                    {t('crm.marketing.campaign.results.reconciles', { frozen: report.frozen })}
                </p>
            ) : (
                <InlineNotice variant="warning" id="crm-marketing-campaign-results-unreconciled">
                    {t('crm.marketing.campaign.results.unreconciled', { frozen: report.frozen })}
                </InlineNotice>
            )}
            <div className="grid grid-cols-2 gap-compact sm:grid-cols-3">
                <CampaignFigure id="crm-marketing-campaign-results-delayed" label={t('crm.marketing.campaign.results.delayed')} value={report.delayed} />
                <CampaignFigure
                    id="crm-marketing-campaign-results-complaints"
                    label={t('crm.marketing.campaign.results.complaints')}
                    value={report.complaints}
                />
                <CampaignFigure
                    id="crm-marketing-campaign-results-unsubscribes"
                    label={t('crm.marketing.campaign.results.unsubscribes')}
                    value={report.unsubscribes}
                />
            </div>
        </>
    );
}

function NotSentReasons({ report }: { report: CampaignReportWire }) {
    const t = useCrmT();
    const reasons = reportNotSentReasons(report);
    return (
        <section className="space-y-tight" aria-labelledby="crm-marketing-campaign-results-not-sent-title">
            <Heading level={3} id="crm-marketing-campaign-results-not-sent-title">
                {t('crm.marketing.campaign.results.notSentTitle')}
            </Heading>
            {reasons.length === 0 ? (
                <p className="text-sm text-content-muted">{t('crm.marketing.campaign.results.notSentEmpty')}</p>
            ) : (
                <ul className="space-y-tight" id="crm-marketing-campaign-results-not-sent">
                    {reasons.map((r) => (
                        <li key={r.code} className="flex items-baseline justify-between gap-default text-sm" data-code={r.code}>
                            <span className="text-content-default">{t(`crm.marketing.campaign.results.notSentCode.${r.code}`)}</span>
                            <span className="tabular-nums text-content-muted">{r.count}</span>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}

function SinkReports({ report }: { report: CampaignReportWire }) {
    const t = useCrmT();
    const { events } = report;
    const reported = events.byKind.some((k) => k.count > 0);
    const pending = pendingEventsOf(report);
    return (
        <section className="space-y-tight" aria-labelledby="crm-marketing-campaign-results-events-title">
            <Heading level={3} id="crm-marketing-campaign-results-events-title">
                {t('crm.marketing.campaign.results.eventsTitle')}
            </Heading>
            {reported ? (
                <ul className="space-y-tight" id="crm-marketing-campaign-results-events">
                    {events.byKind.map((k) => (
                        <li key={k.kind} className="flex items-baseline justify-between gap-default text-sm" data-kind={k.kind}>
                            <span className="text-content-default">{t(`crm.marketing.campaign.results.eventKind.${k.kind}`)}</span>
                            <span className="tabular-nums text-content-muted">{k.count}</span>
                        </li>
                    ))}
                </ul>
            ) : (
                <p className="text-sm text-content-muted" id="crm-marketing-campaign-results-events-none">
                    {t('crm.marketing.campaign.results.eventsEmpty')}
                </p>
            )}
            {reported && (
                <>
                    <p className="text-sm text-content-default" id="crm-marketing-campaign-results-stopped">
                        {t('crm.marketing.campaign.results.stopped', { count: events.stopped })}
                    </p>
                    <p className="text-sm text-content-default" id="crm-marketing-campaign-results-withdrawn">
                        {t('crm.marketing.campaign.results.withdrawn', { count: events.withdrawn })}
                    </p>
                    <p className="text-xs text-content-muted">{t('crm.marketing.campaign.results.eventsNote')}</p>
                </>
            )}
            {pending && (
                <InlineNotice variant="info" id="crm-marketing-campaign-results-pending">
                    {t(pending.atLeast ? 'crm.marketing.campaign.results.pendingAtLeast' : 'crm.marketing.campaign.results.pending', {
                        count: pending.count,
                    })}
                </InlineNotice>
            )}
        </section>
    );
}
