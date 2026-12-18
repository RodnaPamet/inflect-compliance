'use client';

/**
 * A campaign's audience (Inflect Business P09.2b). Before the freeze it is
 * decided again on every read, from the list, the segment, consent and the
 * suppressions, and only a marketer reads it; freezing writes every candidate
 * with its decision, so from then on the campaign has one fixed audience,
 * which every reader of the campaign sees: the counts, each reason a person
 * was left out (counted, never named), and the eligible people a page at a
 * time. A stop recorded after the freeze still keeps a person out when their
 * message is sent: the frozen list says who may be written to, never who must.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { apiGet } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmT, useMemberName } from '../../../_shared/use-crm-ui';
import { AudienceSummary } from '../../AudienceSummary';
import {
    campaignAudiencePath,
    campaignRecipientsPath,
    frozenAudienceReconciles,
    frozenExclusions,
    shortHash,
    type AudienceWire,
    type CampaignDetailWire,
    type CampaignRecipientWire,
} from '../../marketing-ui';
import { serverSentenceOf } from '../../use-marketing';

type RecipientsPage = { rows: CampaignRecipientWire[]; nextCursor: string | null };

function Figure({ id, label, value }: { id: string; label: string; value: number }) {
    return (
        <div className="rounded-lg border border-border-subtle px-3 py-2" id={id}>
            <p className="text-xs text-content-muted">{label}</p>
            <p className="text-lg font-semibold tabular-nums text-content-default">{value}</p>
        </div>
    );
}

/** The live audience a draft would reach now: a marketer's read. */
function LiveAudience({ campaignId }: { campaignId: string }) {
    const read = useTenantSWR<AudienceWire>(campaignAudiencePath(campaignId));
    return (
        <AudienceSummary
            audience={read.data}
            failed={Boolean(read.error) && !read.data}
            failedMessage={serverSentenceOf(read.error)}
            pageAfter={(cursor) => campaignAudiencePath(campaignId, cursor)}
            idPrefix="crm-marketing-campaign-live"
        />
    );
}

/** The frozen audience's eligible people, a page at a time. */
function FrozenRecipients({ campaignId, frozenAt }: { campaignId: string; frozenAt: string }) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const first = useTenantSWR<RecipientsPage>(campaignRecipientsPath(campaignId));
    const [more, setMore] = useState<{ frozenAt: string; rows: CampaignRecipientWire[]; cursor: string | null } | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const [moreFailed, setMoreFailed] = useState(false);

    if (first.error && !first.data) {
        return (
            <InlineNotice variant="error" id="crm-marketing-campaign-recipients-error">
                {serverSentenceOf(first.error) ?? t('crm.marketing.campaign.audience.recipientsFailed')}
            </InlineNotice>
        );
    }
    if (!first.data) {
        return (
            <p className="text-sm text-content-muted" aria-live="polite">
                {t('crm.marketing.audience.reading')}
            </p>
        );
    }
    // Pages read for another freeze are never mixed in (a campaign is frozen once, but a page outlives a read).
    const extra = more?.frozenAt === frozenAt ? more : null;
    const rows = [...first.data.rows, ...(extra?.rows ?? [])];
    const cursor = extra ? extra.cursor : first.data.nextCursor;

    function loadMore() {
        if (!cursor) return;
        setLoadingMore(true);
        setMoreFailed(false);
        apiGet<RecipientsPage>(apiUrl(campaignRecipientsPath(campaignId, cursor)))
            .then((page) =>
                setMore((prev) => ({
                    frozenAt,
                    rows: [...(prev?.frozenAt === frozenAt ? prev.rows : []), ...page.rows],
                    cursor: page.nextCursor,
                })),
            )
            .catch(() => setMoreFailed(true))
            .finally(() => setLoadingMore(false));
    }

    return (
        <>
            {rows.length === 0 ? (
                <p className="text-sm text-content-muted" id="crm-marketing-campaign-recipients-none">
                    {t('crm.marketing.audience.eligibleNone')}
                </p>
            ) : (
                <ol className="divide-y divide-border-subtle" id="crm-marketing-campaign-recipients">
                    {rows.map((r) => (
                        <li key={r.personId} className="flex flex-wrap items-baseline justify-between gap-x-default gap-y-tight py-2 text-sm">
                            <span className="font-medium text-content-default">
                                {r.fullName ?? t('crm.marketing.campaign.audience.privatePerson')}
                            </span>
                            <span className="text-content-muted">
                                {r.addressHint ?? '—'} · {t(`crm.marketing.language.${r.language}`)}
                            </span>
                        </li>
                    ))}
                </ol>
            )}
            {cursor && (
                <div className="flex flex-col items-center gap-tight pt-2">
                    <Button
                        variant="secondary"
                        size="sm"
                        onClick={loadMore}
                        disabled={loadingMore}
                        loading={loadingMore}
                        id="crm-marketing-campaign-recipients-more"
                    >
                        {t('crm.common.loadMore')}
                    </Button>
                    {moreFailed && (
                        <p className="text-xs text-content-error" role="alert">
                            {t('crm.common.loadMoreFailed')}
                        </p>
                    )}
                </div>
            )}
        </>
    );
}

export function CampaignAudiencePanel({ detail, marketer }: { detail: CampaignDetailWire; marketer: boolean }) {
    const t = useCrmT();
    const nameOf = useMemberName(t('crm.marketing.campaign.someone'));
    const { campaign, audience } = detail;

    if (!audience) {
        return (
            <section className="space-y-default" aria-labelledby="crm-marketing-campaign-audience-title" id="crm-marketing-campaign-audience">
                <Heading level={3} id="crm-marketing-campaign-audience-title">
                    {t('crm.marketing.campaign.audience.liveTitle')}
                </Heading>
                <p className="text-sm text-content-muted" id="crm-marketing-campaign-audience-unfrozen">
                    {t('crm.marketing.campaign.audience.unfrozen')}
                </p>
                {marketer && campaign.status !== 'ARCHIVED' ? (
                    <LiveAudience campaignId={campaign.id} />
                ) : (
                    <p className="text-sm text-content-muted">{t('crm.marketing.campaign.audience.liveMarketerOnly')}</p>
                )}
            </section>
        );
    }

    const exclusions = frozenExclusions(audience);
    const excluded = audience.recipientCount - audience.eligibleCount;
    return (
        <div className="space-y-section">
            <section className="space-y-default" aria-labelledby="crm-marketing-campaign-audience-title" id="crm-marketing-campaign-audience">
                <Heading level={3} id="crm-marketing-campaign-audience-title">
                    {t('crm.marketing.campaign.audience.frozenTitle')}
                </Heading>
                <div className="grid grid-cols-2 gap-compact sm:grid-cols-4">
                    <Figure id="crm-marketing-campaign-frozen-outside" label={t('crm.marketing.audience.outsideSegment')} value={audience.outsideSegmentCount} />
                    <Figure id="crm-marketing-campaign-frozen-candidates" label={t('crm.marketing.campaign.audience.candidates')} value={audience.recipientCount} />
                    <Figure id="crm-marketing-campaign-frozen-excluded" label={t('crm.marketing.audience.excluded')} value={excluded} />
                    <Figure id="crm-marketing-campaign-frozen-eligible" label={t('crm.marketing.audience.eligible')} value={audience.eligibleCount} />
                </div>
                <p className="text-xs text-content-muted" id="crm-marketing-campaign-frozen-by">
                    {t('crm.marketing.campaign.audience.frozenBy', {
                        who: nameOf(audience.frozenByUserId),
                        when: formatDateTime(audience.frozenAt),
                        hash: shortHash(audience.audienceHash),
                    })}{' '}
                    {t('crm.marketing.audience.byLanguage', { bg: audience.eligibleByLanguage.bg, en: audience.eligibleByLanguage.en })}
                </p>
                {!frozenAudienceReconciles(audience) && (
                    <InlineNotice variant="warning" id="crm-marketing-campaign-frozen-unreconciled">
                        {t('crm.marketing.audience.unreconciled')}
                    </InlineNotice>
                )}
                <p className="text-sm text-content-muted">{t('crm.marketing.campaign.audience.stillChecked')}</p>
            </section>

            <section className="space-y-tight" aria-labelledby="crm-marketing-campaign-frozen-reasons-title">
                <Heading level={3} id="crm-marketing-campaign-frozen-reasons-title">
                    {t('crm.marketing.audience.reasonsTitle')}
                </Heading>
                {exclusions.length === 0 ? (
                    <p className="text-sm text-content-muted">{t('crm.marketing.audience.reasonsNone')}</p>
                ) : (
                    <ul className="space-y-tight" id="crm-marketing-campaign-frozen-reasons">
                        {exclusions.map((e) => (
                            <li key={e.reason} className="flex items-baseline justify-between gap-default text-sm" data-reason={e.reason}>
                                <span className="text-content-default">{t(`crm.marketing.audience.reason.${e.reason}`)}</span>
                                <span className="tabular-nums text-content-muted">{e.count}</span>
                            </li>
                        ))}
                    </ul>
                )}
            </section>

            <section className="space-y-tight" aria-labelledby="crm-marketing-campaign-recipients-title">
                <Heading level={3} id="crm-marketing-campaign-recipients-title">
                    {t('crm.marketing.audience.peopleTitle')}
                </Heading>
                <FrozenRecipients campaignId={campaign.id} frozenAt={audience.frozenAt} />
            </section>
        </div>
    );
}
