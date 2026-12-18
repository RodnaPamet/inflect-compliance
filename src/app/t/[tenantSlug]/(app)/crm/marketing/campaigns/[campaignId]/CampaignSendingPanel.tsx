'use client';

/**
 * How a campaign's sending stands (Inflect Business P09.2b): against its
 * frozen audience, how many messages the simulated mail sink took, how many
 * it refused, how many people were left out when their turn came (consent
 * and the stop list are asked again at sending), how many are in progress
 * and how many are still to reach. These are counts of what was handed to
 * the sink, never of what anybody read: no message leaves Inflect.
 */
import { InlineNotice } from '@/components/ui/inline-notice';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useCrmT } from '../../../_shared/use-crm-ui';
import { campaignPauseCodeOf, deliveryProgress, type CampaignDetailWire } from '../../marketing-ui';

function Figure({ id, label, value }: { id: string; label: string; value: number }) {
    return (
        <div className="rounded-lg border border-border-subtle px-3 py-2" id={id}>
            <p className="text-xs text-content-muted">{label}</p>
            <p className="text-lg font-semibold tabular-nums text-content-default">{value}</p>
        </div>
    );
}

export function CampaignSendingPanel({ detail }: { detail: CampaignDetailWire }) {
    const t = useCrmT();
    const { campaign, deliveries, audience, dispatch, decisions } = detail;
    const pauseCode = campaign.status === 'PAUSED' ? campaignPauseCodeOf(decisions) : null;
    const completed = campaign.status === 'SENT' ? decisions.find((d) => d.kind === 'COMPLETE') : undefined;

    return (
        <section className="space-y-default" aria-labelledby="crm-marketing-campaign-sending-title" id="crm-marketing-campaign-sending">
            <Heading level={3} id="crm-marketing-campaign-sending-title">
                {t('crm.marketing.campaign.sending.title')}
            </Heading>
            <p className="text-sm text-content-muted">{t('crm.marketing.campaign.sinkOnly')}</p>
            {dispatch.stopped && (
                <InlineNotice variant="warning" id="crm-marketing-campaign-sending-stopped">
                    {t('crm.marketing.campaign.sending.stopped')}
                </InlineNotice>
            )}
            {campaign.status === 'PAUSED' && (
                <InlineNotice variant="warning" id="crm-marketing-campaign-sending-paused">
                    {pauseCode ? t(`crm.marketing.campaign.pauseCode.${pauseCode}`) : t('crm.marketing.campaign.sending.pausedUnknown')}
                </InlineNotice>
            )}
            {completed && (
                <p className="text-sm text-content-default" id="crm-marketing-campaign-sending-completed">
                    {t('crm.marketing.campaign.sending.completed', { when: formatDateTime(completed.decidedAt) })}
                </p>
            )}
            {!deliveries || !audience ? (
                <p className="text-sm text-content-muted" id="crm-marketing-campaign-sending-none">
                    {t('crm.marketing.campaign.sending.notStarted')}
                </p>
            ) : (
                <SendingFigures eligibleCount={audience.eligibleCount} deliveries={deliveries} />
            )}
        </section>
    );
}

function SendingFigures({
    eligibleCount,
    deliveries,
}: {
    eligibleCount: number;
    deliveries: NonNullable<CampaignDetailWire['deliveries']>;
}) {
    const t = useCrmT();
    const progress = deliveryProgress(eligibleCount, deliveries);
    return (
        <>
            <div className="grid grid-cols-2 gap-compact sm:grid-cols-3">
                <Figure id="crm-marketing-campaign-sending-eligible" label={t('crm.marketing.campaign.sending.eligible')} value={eligibleCount} />
                <Figure id="crm-marketing-campaign-sending-accepted" label={t('crm.marketing.campaign.sending.accepted')} value={deliveries.accepted} />
                <Figure id="crm-marketing-campaign-sending-refused" label={t('crm.marketing.campaign.sending.refused')} value={deliveries.refused} />
                <Figure id="crm-marketing-campaign-sending-skipped" label={t('crm.marketing.campaign.sending.skipped')} value={deliveries.skipped} />
                <Figure id="crm-marketing-campaign-sending-submitting" label={t('crm.marketing.campaign.sending.submitting')} value={deliveries.submitting} />
                <Figure id="crm-marketing-campaign-sending-remaining" label={t('crm.marketing.campaign.sending.remaining')} value={progress.remaining} />
            </div>
            {progress.overCounted && (
                <InlineNotice variant="warning" id="crm-marketing-campaign-sending-overcounted">
                    {t('crm.marketing.campaign.sending.overCounted')}
                </InlineNotice>
            )}
            <p className="text-xs text-content-muted">{t('crm.marketing.campaign.sending.skippedNote')}</p>
        </>
    );
}
