'use client';

/**
 * One campaign (Inflect Business P09.1b): its list, its segment and the
 * audience it would reach now, with how many each rule keeps out. A draft's
 * name and segment can be changed, naming the version on screen; archiving
 * is final. Nothing here sends anything.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { crmSend } from '../_shared/crm-ui';
import { useCrmT } from '../_shared/use-crm-ui';
import { ArchiveCampaignDialog } from './ArchiveCampaignDialog';
import { AudienceSummary } from './AudienceSummary';
import { CAMPAIGN_STATUS_VARIANT, campaignAudiencePath, type AudienceWire, type CampaignWire } from './marketing-ui';
import { WHOLE_LIST, serverSentenceOf, useSegmentOptions } from './use-marketing';

export function CampaignSheet({ campaignId, onChanged, onClose }: { campaignId: string; onChanged: () => void; onClose: () => void }) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const campaignRead = useTenantSWR<CampaignWire>(`/crm/marketing/campaigns/${campaignId}`);
    const campaign = campaignRead.data;
    const audienceRead = useTenantSWR<AudienceWire>(campaign ? campaignAudiencePath(campaignId) : null);
    const segments = useSegmentOptions(campaign && campaign.status === 'DRAFT' ? campaign.listId : null);

    // What the person typed, for the version on screen; a newer version drops it.
    const [edits, setEdits] = useState<{ version: number; label?: string; segmentId?: string } | null>(null);
    const [saving, setSaving] = useState(false);
    const [archiving, setArchiving] = useState(false);
    const [notice, setNotice] = useState<{ tone: 'success' | 'error' | 'warning'; text: string } | null>(null);

    const editable = campaign?.status === 'DRAFT';
    const own = campaign && edits?.version === campaign.version ? edits : null;
    const draft = campaign ? { label: own?.label ?? campaign.label, segmentId: own?.segmentId ?? campaign.segmentId ?? WHOLE_LIST } : null;
    const edit = (next: { label?: string; segmentId?: string }) => {
        if (campaign) setEdits({ ...(own ?? {}), ...next, version: campaign.version });
    };
    const changed: { label?: string; segmentId?: string | null } = {};
    if (campaign && draft) {
        if (draft.label.trim() !== campaign.label) changed.label = draft.label.trim();
        const segment = draft.segmentId === WHOLE_LIST ? null : draft.segmentId;
        if (segment !== campaign.segmentId) changed.segmentId = segment;
    }
    const hasChanges = Object.keys(changed).length > 0;

    async function send(body: Record<string, unknown>, done: string): Promise<void> {
        if (!campaign) return;
        setNotice(null);
        const result = await crmSend<CampaignWire>(
            apiUrl(`/crm/marketing/campaigns/${campaignId}`),
            'PATCH',
            { expectedVersion: campaign.version, ...body },
            t('crm.marketing.campaigns.sheet.failed'),
        );
        if (!result.ok) {
            // A stale version: read the campaign again and ask the person to make the change again.
            if (result.reason === 'CRM_STALE_VERSION') {
                await campaignRead.mutate();
                setNotice({ tone: 'warning', text: t('crm.marketing.common.stale') });
                return;
            }
            setNotice({ tone: 'error', text: result.message });
            return;
        }
        await campaignRead.mutate(result.body, { revalidate: false });
        void audienceRead.mutate();
        onChanged();
        setNotice({ tone: 'success', text: done });
    }

    async function save() {
        if (!hasChanges) return;
        setSaving(true);
        await send(changed, t('crm.marketing.campaigns.sheet.saved'));
        setSaving(false);
    }

    const title = campaign?.label ?? t('crm.marketing.campaigns.sheet.loading');
    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="md" title={title}>
            <Sheet.Header title={title} description={campaign ? t('crm.marketing.campaigns.sheet.forList', { list: campaign.listLabel }) : undefined} />
            <Sheet.Body>
                <div className="space-y-section">
                    {campaignRead.error && !campaign && (
                        <InlineNotice variant="error" id="crm-marketing-campaign-sheet-error">
                            {serverSentenceOf(campaignRead.error) ?? t('crm.marketing.campaigns.sheet.readFailed')}
                        </InlineNotice>
                    )}
                    {notice && (
                        <InlineNotice variant={notice.tone} id="crm-marketing-campaign-sheet-notice">
                            {notice.text}
                        </InlineNotice>
                    )}
                    {campaign && (
                        <div className="flex flex-wrap items-center gap-compact text-sm">
                            <StatusBadge variant={CAMPAIGN_STATUS_VARIANT[campaign.status as keyof typeof CAMPAIGN_STATUS_VARIANT] ?? 'neutral'}>
                                {t(`crm.marketing.campaignStatus.${campaign.status}`)}
                            </StatusBadge>
                            <span className="text-content-muted">
                                {t('crm.marketing.campaigns.sheet.purpose')} <code className="text-xs">{campaign.purposeKey}</code>
                            </span>
                            <span className="text-content-muted">
                                {t('crm.marketing.campaigns.sheet.segment', { segment: campaign.segmentLabel ?? t('crm.marketing.campaigns.wholeList') })}
                            </span>
                        </div>
                    )}

                    {campaign && editable && draft && (
                        <div className="space-y-default" id="crm-marketing-campaign-edit">
                            <FormField label={t('crm.marketing.campaigns.form.label')}>
                                <Input
                                    id="crm-marketing-campaign-edit-label"
                                    value={draft.label}
                                    maxLength={200}
                                    onChange={(e) => edit({ label: e.target.value })}
                                />
                            </FormField>
                            <FormField label={t('crm.marketing.campaigns.form.segment')} description={t('crm.marketing.campaigns.form.segmentHint')}>
                                <Combobox
                                    hideSearch
                                    matchTriggerWidth
                                    options={segments.options}
                                    selected={segments.options.find((o) => o.value === draft.segmentId) ?? null}
                                    setSelected={(o) => edit({ segmentId: o?.value ?? WHOLE_LIST })}
                                    id="crm-marketing-campaign-edit-segment"
                                />
                            </FormField>
                            <div className="flex flex-wrap justify-end gap-compact">
                                <Button variant="secondary" onClick={() => setArchiving(true)} disabled={saving} id="crm-marketing-campaign-archive">
                                    {t('crm.marketing.campaigns.sheet.archive')}
                                </Button>
                                <Button
                                    variant="primary"
                                    onClick={() => void save()}
                                    disabled={saving || !hasChanges || draft.label.trim().length === 0}
                                    loading={saving}
                                    id="crm-marketing-campaign-save"
                                >
                                    {t('crm.marketing.campaigns.sheet.save')}
                                </Button>
                            </div>
                        </div>
                    )}

                    {campaign && (
                        <AudienceSummary
                            audience={audienceRead.data}
                            failed={Boolean(audienceRead.error) && !audienceRead.data}
                            failedMessage={serverSentenceOf(audienceRead.error)}
                            pageAfter={(cursor) => campaignAudiencePath(campaignId, cursor)}
                            idPrefix="crm-marketing-campaign-audience"
                        />
                    )}
                </div>
            </Sheet.Body>
            {campaign && (
                <ArchiveCampaignDialog
                    open={archiving}
                    setOpen={setArchiving}
                    name={campaign.label}
                    onConfirm={() => send({ archive: true }, t('crm.marketing.campaigns.sheet.archived'))}
                />
            )}
        </Sheet>
    );
}
