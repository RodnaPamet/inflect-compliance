'use client';

/**
 * Rename a campaign, or change a draft's segment (Inflect Business P09.2b).
 * A segment changes only before the audience is frozen; after that the
 * frozen list is the campaign's, and only its name changes. Sends only what
 * changed, with the version on screen.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { crmSend } from '../../../_shared/crm-ui';
import { useCrmT } from '../../../_shared/use-crm-ui';
import type { CampaignWire } from '../../marketing-ui';
import { WHOLE_LIST, useSegmentOptions } from '../../use-marketing';

export type EditCampaignOutcome = { kind: 'saved'; campaign: CampaignWire } | { kind: 'stale' };

export function EditCampaignModal({
    campaign,
    segmentEditable,
    onClose,
    onDone,
}: {
    campaign: CampaignWire;
    segmentEditable: boolean;
    onClose: () => void;
    onDone: (outcome: EditCampaignOutcome) => void | Promise<void>;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const segments = useSegmentOptions(segmentEditable ? campaign.listId : null);
    const [label, setLabel] = useState(campaign.label);
    const [segmentId, setSegmentId] = useState<string>(campaign.segmentId ?? WHOLE_LIST);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const trimmed = label.trim();
    const segment = segmentId === WHOLE_LIST ? null : segmentId;
    const changed: { label?: string; segmentId?: string | null } = {};
    if (trimmed !== campaign.label) changed.label = trimmed;
    if (segmentEditable && segment !== campaign.segmentId) changed.segmentId = segment;
    const hasChanges = Object.keys(changed).length > 0;

    async function save() {
        setError(null);
        setSaving(true);
        const result = await crmSend<CampaignWire>(
            apiUrl(`/crm/marketing/campaigns/${campaign.id}`),
            'PATCH',
            { expectedVersion: campaign.version, ...changed },
            t('crm.marketing.campaign.saveFailed'),
        );
        setSaving(false);
        if (!result.ok) {
            if (result.reason === 'CRM_STALE_VERSION') {
                await onDone({ kind: 'stale' });
                return;
            }
            setError(result.message);
            return;
        }
        await onDone({ kind: 'saved', campaign: result.body });
    }

    const title = t('crm.marketing.campaign.editForm.title');
    const description = segmentEditable ? t('crm.marketing.campaign.editForm.description') : t('crm.marketing.campaign.editForm.frozenDescription');
    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
            size="sm"
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    <FormField label={t('crm.marketing.campaigns.form.label')}>
                        <Input id="crm-marketing-campaign-edit-label" value={label} maxLength={200} onChange={(e) => setLabel(e.target.value)} />
                    </FormField>
                    {segmentEditable && (
                        <FormField label={t('crm.marketing.campaigns.form.segment')} description={t('crm.marketing.campaigns.form.segmentHint')}>
                            <Combobox
                                hideSearch
                                matchTriggerWidth
                                options={segments.options}
                                selected={segments.options.find((o) => o.value === segmentId) ?? null}
                                setSelected={(o) => setSegmentId(o?.value ?? WHOLE_LIST)}
                                id="crm-marketing-campaign-edit-segment"
                            />
                        </FormField>
                    )}
                    {error && (
                        <InlineNotice variant="error" id="crm-marketing-campaign-edit-error">
                            {error}
                        </InlineNotice>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button
                        variant="primary"
                        onClick={() => void save()}
                        disabled={saving || !hasChanges || trimmed.length === 0}
                        loading={saving}
                        id="crm-marketing-campaign-edit-save"
                    >
                        {t('crm.marketing.campaign.editForm.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
