'use client';

/**
 * A campaign's history (Inflect Business P09.2b): every decision taken on it,
 * newest first, each with who took it (or that Inflect did, for a pause it
 * made itself), when, the step it made, its reason code, and the message
 * revision and audience it bound to by hash; then every revision of the
 * message. The record is written once and never changed, so this list is
 * what an approver and an auditor read.
 */
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useCrmT, useMemberName } from '../../../_shared/use-crm-ui';
import { shortHash, type CampaignDetailWire } from '../../marketing-ui';

type Decision = CampaignDetailWire['decisions'][number];

/** A decision's reason code as words: a return's and a cancellation's from their lists, a pause's from its own. */
function codeKeyOf(decision: Decision): string | null {
    if (!decision.decisionCode) return null;
    if (decision.kind === 'PAUSE') return `crm.marketing.campaign.pauseCode.${decision.decisionCode}`;
    if (decision.kind === 'RETURN' || decision.kind === 'CANCEL') return `crm.marketing.campaign.code.${decision.kind}.${decision.decisionCode}`;
    return null;
}

export function CampaignHistoryPanel({ detail }: { detail: CampaignDetailWire }) {
    const t = useCrmT();
    const nameOf = useMemberName(t('crm.marketing.campaign.someone'));
    const numberOf = new Map(detail.revisions.map((r) => [r.id, r.revisionNumber]));

    return (
        <div className="space-y-section">
            <section className="space-y-default" aria-labelledby="crm-marketing-campaign-decisions-title" id="crm-marketing-campaign-history">
                <Heading level={3} id="crm-marketing-campaign-decisions-title">
                    {t('crm.marketing.campaign.history.decisionsTitle')}
                </Heading>
                {detail.decisions.length === 0 ? (
                    <p className="text-sm text-content-muted" id="crm-marketing-campaign-decisions-none">
                        {t('crm.marketing.campaign.history.noDecisions')}
                    </p>
                ) : (
                    <ol className="divide-y divide-border-subtle" id="crm-marketing-campaign-decisions">
                        {detail.decisions.map((d) => {
                            const codeKey = codeKeyOf(d);
                            const revisionNumber = d.revisionId ? numberOf.get(d.revisionId) : undefined;
                            return (
                                <li key={d.id} className="space-y-tight py-3 text-sm" data-kind={d.kind}>
                                    <div className="flex flex-wrap items-baseline justify-between gap-x-default gap-y-tight">
                                        <span className="font-medium text-content-default">
                                            {t(`crm.marketing.campaign.decisionKind.${d.kind}`)}
                                        </span>
                                        <span className="text-content-muted">
                                            {t('crm.marketing.campaign.history.step', {
                                                from: t(`crm.marketing.campaignStatus.${d.fromStatus}`),
                                                to: t(`crm.marketing.campaignStatus.${d.toStatus}`),
                                            })}
                                        </span>
                                    </div>
                                    <p className="text-content-muted">
                                        {d.decidedByUserId
                                            ? t('crm.marketing.campaign.history.by', { who: nameOf(d.decidedByUserId), when: formatDateTime(d.decidedAt) })
                                            : t('crm.marketing.campaign.history.bySystem', { when: formatDateTime(d.decidedAt) })}
                                    </p>
                                    {codeKey && <p className="text-content-default">{t(codeKey)}</p>}
                                    {(revisionNumber !== undefined || d.contentHash || d.audienceHash) && (
                                        <p className="text-xs text-content-muted">
                                            {[
                                                revisionNumber !== undefined
                                                    ? t('crm.marketing.campaign.history.revision', { number: revisionNumber })
                                                    : null,
                                                d.contentHash ? t('crm.marketing.campaign.history.contentHash', { hash: shortHash(d.contentHash) }) : null,
                                                d.audienceHash ? t('crm.marketing.campaign.history.audienceHash', { hash: shortHash(d.audienceHash) }) : null,
                                            ]
                                                .filter(Boolean)
                                                .join(' · ')}
                                        </p>
                                    )}
                                </li>
                            );
                        })}
                    </ol>
                )}
            </section>

            <section className="space-y-default" aria-labelledby="crm-marketing-campaign-revisions-title">
                <Heading level={3} id="crm-marketing-campaign-revisions-title">
                    {t('crm.marketing.campaign.history.revisionsTitle')}
                </Heading>
                {detail.revisions.length === 0 ? (
                    <p className="text-sm text-content-muted" id="crm-marketing-campaign-revisions-none">
                        {t('crm.marketing.campaign.history.noRevisions')}
                    </p>
                ) : (
                    <ol className="divide-y divide-border-subtle" id="crm-marketing-campaign-revisions">
                        {detail.revisions.map((r) => (
                            <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-x-default gap-y-tight py-2 text-sm">
                                <span className="font-medium text-content-default">
                                    {t('crm.marketing.campaign.history.revision', { number: r.revisionNumber })}
                                    {detail.revision?.id === r.id ? ` · ${t('crm.marketing.campaign.history.current')}` : ''}
                                </span>
                                <span className="text-content-muted">
                                    {t('crm.marketing.campaign.history.by', { who: nameOf(r.authorUserId), when: formatDateTime(r.createdAt) })} ·{' '}
                                    {shortHash(r.contentHash)}
                                </span>
                            </li>
                        ))}
                    </ol>
                )}
            </section>
        </div>
    );
}
