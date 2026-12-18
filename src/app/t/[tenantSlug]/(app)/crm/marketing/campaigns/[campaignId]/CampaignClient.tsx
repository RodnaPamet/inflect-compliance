'use client';

/**
 * One campaign (Inflect Business P09.2b). Four tabs: the message in both
 * languages with its test sends, the audience (who would be reached now
 * before the freeze; the frozen recipients after it), how sending stands and,
 * once the audience is frozen, what happened to the messages (P09.3b), and
 * every decision taken on it. The header offers each next step as the read's
 * `can` says: a marketer writes, freezes, tests and submits; another person
 * approves or returns it; either starts, pauses, resumes or cancels sending.
 * Every step names the version on screen, and a stale refusal reads the
 * campaign again and asks the person to act again.
 *
 * Sending reaches only the simulated mail sink inside Inflect: no message
 * leaves for a mailbox.
 */
import { useState } from 'react';
import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { InlineNotice } from '@/components/ui/inline-notice';
import { MetaStrip, type MetaItem } from '@/components/ui/meta-strip';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { crmSend } from '../../../_shared/crm-ui';
import { useCrmHref, useCrmT } from '../../../_shared/use-crm-ui';
import { ArchiveCampaignDialog } from '../../ArchiveCampaignDialog';
import { DispatchHoldBanner } from '../../DispatchHoldBanner';
import {
    CAMPAIGN_STATUS_VARIANT,
    campaignDetailPath,
    newCampaignCommandId,
    type CampaignAskedStep,
    type CampaignDetailWire,
    type CampaignOneClickDecision,
    type CampaignWire,
} from '../../marketing-ui';
import { CampaignActions } from './CampaignActions';
import { CampaignAudiencePanel } from './CampaignAudiencePanel';
import { CampaignHistoryPanel } from './CampaignHistoryPanel';
import { CampaignMessageModal, type CampaignMessageOutcome } from './CampaignMessageModal';
import { CampaignMessagePanel } from './CampaignMessagePanel';
import { CampaignResultsPanel } from './CampaignResultsPanel';
import { CampaignSendingPanel } from './CampaignSendingPanel';
import { CampaignStepModal, type CampaignStepOutcome } from './CampaignStepModal';
import { EditCampaignModal, type EditCampaignOutcome } from './EditCampaignModal';

type TabKey = 'message' | 'audience' | 'sending' | 'history';

type Notice = { tone: 'success' | 'error' | 'warning' | 'info'; text: string };

/** The tab a campaign opens on: its sending once that has started, else its message. */
function firstTabOf(status: string): TabKey {
    return status === 'SENDING' || status === 'PAUSED' || status === 'SENT' ? 'sending' : 'message';
}

export function CampaignClient({ initial, marketer }: { initial: CampaignDetailWire; marketer: boolean }) {
    const t = useCrmT();
    const href = useCrmHref();
    const apiUrl = useTenantApiUrl();
    const read = useTenantSWR<CampaignDetailWire>(campaignDetailPath(initial.campaign.id), { fallbackData: initial });
    const detail = read.data ?? initial;
    const { campaign } = detail;
    const [tab, setTab] = useState<TabKey>(() => firstTabOf(initial.campaign.status));
    const [notice, setNotice] = useState<Notice | null>(null);
    const [busy, setBusy] = useState<CampaignOneClickDecision | null>(null);
    const [step, setStep] = useState<CampaignAskedStep | null>(null);
    const [writing, setWriting] = useState(false);
    const [editing, setEditing] = useState(false);
    const [archiving, setArchiving] = useState(false);

    const reread = () => void read.mutate();
    const staleNotice = async () => {
        await read.mutate();
        setNotice({ tone: 'warning', text: t('crm.marketing.common.stale') });
    };

    /** One click, one decision: a lost answer is clicked again, under a new id, against the version then on screen. */
    async function decide(kind: CampaignOneClickDecision) {
        setNotice(null);
        setBusy(kind);
        const result = await crmSend<{ campaign: CampaignWire }>(
            apiUrl(`/crm/marketing/campaigns/${campaign.id}/decisions`),
            'POST',
            { kind, expectedVersion: campaign.version, commandId: newCampaignCommandId(`crm-campaign-${kind.toLowerCase()}`) },
            t('crm.marketing.campaign.decisionFailed'),
        );
        setBusy(null);
        if (!result.ok) {
            if (result.reason === 'CRM_STALE_VERSION') {
                await staleNotice();
                return;
            }
            setNotice({ tone: 'error', text: result.message });
            void read.mutate();
            return;
        }
        await read.mutate();
        setNotice({ tone: 'success', text: t(`crm.marketing.campaign.done.${kind}`) });
    }

    async function archive() {
        setNotice(null);
        const result = await crmSend<CampaignWire>(
            apiUrl(`/crm/marketing/campaigns/${campaign.id}`),
            'PATCH',
            { expectedVersion: campaign.version, archive: true },
            t('crm.marketing.campaign.archiveFailed'),
        );
        if (!result.ok) {
            if (result.reason === 'CRM_STALE_VERSION') {
                await staleNotice();
                return;
            }
            setNotice({ tone: 'error', text: result.message });
            return;
        }
        await read.mutate();
        setNotice({ tone: 'success', text: t('crm.marketing.campaign.done.ARCHIVE') });
    }

    const meta: MetaItem[] = [
        {
            kind: 'status',
            label: t('crm.marketing.campaign.metaStatus'),
            value: t(`crm.marketing.campaignStatus.${campaign.status}`),
            variant: CAMPAIGN_STATUS_VARIANT[campaign.status as keyof typeof CAMPAIGN_STATUS_VARIANT] ?? 'neutral',
            id: 'crm-marketing-campaign-status',
        },
        { label: t('crm.marketing.campaign.metaList'), value: campaign.listLabel, id: 'crm-marketing-campaign-list' },
        {
            label: t('crm.marketing.campaign.metaSegment'),
            value: campaign.segmentLabel ?? t('crm.marketing.campaigns.wholeList'),
            id: 'crm-marketing-campaign-segment',
        },
        { label: t('crm.marketing.campaign.metaPurpose'), value: campaign.purposeKey, id: 'crm-marketing-campaign-purpose' },
        { label: t('crm.marketing.campaign.metaChanged'), value: formatDateTime(campaign.updatedAt) },
    ];

    const deliveryTotal = detail.deliveries
        ? detail.deliveries.accepted + detail.deliveries.refused + detail.deliveries.skipped + detail.deliveries.submitting
        : undefined;

    return (
        <EntityDetailLayout<TabKey>
            back={{ smart: true }}
            breadcrumbs={[{ label: t('crm.marketing.title'), href: href('crm/marketing?view=campaigns') }, { label: campaign.label }]}
            title={campaign.label}
            meta={<MetaStrip items={meta} />}
            actions={
                <CampaignActions
                    can={detail.can}
                    editable={marketer && campaign.status !== 'ARCHIVED'}
                    busy={busy}
                    onDecide={(kind) => void decide(kind)}
                    onAsk={(next) => {
                        setNotice(null);
                        setStep(next);
                    }}
                    onEdit={() => {
                        setNotice(null);
                        setEditing(true);
                    }}
                    onArchive={() => setArchiving(true)}
                />
            }
            tabs={[
                { key: 'message', label: t('crm.marketing.campaign.tabMessage') },
                { key: 'audience', label: t('crm.marketing.campaign.tabAudience'), count: detail.audience?.eligibleCount },
                { key: 'sending', label: t('crm.marketing.campaign.tabSending'), count: deliveryTotal },
                { key: 'history', label: t('crm.marketing.campaign.tabHistory'), count: detail.decisions.length },
            ]}
            activeTab={tab}
            onTabChange={setTab}
        >
            <div className="space-y-default">
                <DispatchHoldBanner idPrefix="crm-marketing-campaign-hold" onReleased={reread} />
                {campaign.status === 'ARCHIVED' && (
                    <InlineNotice variant="info" id="crm-marketing-campaign-archived">
                        {t('crm.marketing.campaign.archivedNotice')}
                    </InlineNotice>
                )}
                {notice && (
                    <InlineNotice variant={notice.tone} id="crm-marketing-campaign-notice" onDismiss={() => setNotice(null)}>
                        {notice.text}
                    </InlineNotice>
                )}
                {tab === 'message' && (
                    <CampaignMessagePanel
                        detail={detail}
                        onWrite={() => {
                            setNotice(null);
                            setWriting(true);
                        }}
                        onTestSent={(language) => {
                            void read.mutate();
                            setNotice({ tone: 'success', text: t('crm.marketing.campaign.testSent', { language: t(`crm.marketing.language.${language}`) }) });
                        }}
                        onStale={() => void staleNotice()}
                    />
                )}
                {tab === 'audience' && <CampaignAudiencePanel detail={detail} marketer={marketer} />}
                {tab === 'sending' && (
                    <div className="space-y-section">
                        <CampaignSendingPanel detail={detail} />
                        {/* Keyed by the version, so a step taken on the campaign reads its results again. */}
                        {detail.audience && <CampaignResultsPanel key={campaign.version} campaignId={campaign.id} />}
                    </div>
                )}
                {tab === 'history' && <CampaignHistoryPanel detail={detail} />}
            </div>
            {writing && (
                <CampaignMessageModal
                    campaign={campaign}
                    revision={detail.revision}
                    onClose={() => setWriting(false)}
                    onDone={async (outcome: CampaignMessageOutcome) => {
                        setWriting(false);
                        if (outcome.kind === 'stale') {
                            await staleNotice();
                            return;
                        }
                        await read.mutate();
                        setNotice({
                            tone: outcome.unchanged ? 'info' : 'success',
                            text: t(outcome.unchanged ? 'crm.marketing.campaign.messageUnchanged' : 'crm.marketing.campaign.messageSaved'),
                        });
                    }}
                />
            )}
            {step && (
                <CampaignStepModal
                    step={step}
                    detail={detail}
                    marketer={marketer}
                    onClose={() => setStep(null)}
                    onDone={async (outcome: CampaignStepOutcome) => {
                        setStep(null);
                        if (outcome.kind === 'stale') {
                            await staleNotice();
                            return;
                        }
                        await read.mutate();
                        setNotice({ tone: 'success', text: t(`crm.marketing.campaign.done.${outcome.step}`) });
                    }}
                />
            )}
            {editing && (
                <EditCampaignModal
                    campaign={campaign}
                    segmentEditable={detail.can.editSegment}
                    onClose={() => setEditing(false)}
                    onDone={async (outcome: EditCampaignOutcome) => {
                        setEditing(false);
                        if (outcome.kind === 'stale') {
                            await staleNotice();
                            return;
                        }
                        await read.mutate();
                        setNotice({ tone: 'success', text: t('crm.marketing.campaign.saved') });
                    }}
                />
            )}
            <ArchiveCampaignDialog open={archiving} setOpen={setArchiving} name={campaign.label} onConfirm={archive} />
        </EntityDetailLayout>
    );
}
