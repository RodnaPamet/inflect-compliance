'use client';

/**
 * Start a campaign (Inflect Business P09.1b): a name, the list it is for and,
 * optionally, one of that list's segments. It starts as a draft; its purpose
 * is the list's, so whose consent counts is decided by the list.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { crmSend } from '../_shared/crm-ui';
import { useCrmT } from '../_shared/use-crm-ui';
import type { CampaignWire } from './marketing-ui';
import { WHOLE_LIST, useListOptions, useSegmentOptions } from './use-marketing';

export function NewCampaignModal({ onClose, onCreated }: { onClose: () => void; onCreated: (campaign: CampaignWire) => void }) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const [label, setLabel] = useState('');
    const [listId, setListId] = useState<string | null>(null);
    const [segmentId, setSegmentId] = useState<string>(WHOLE_LIST);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const lists = useListOptions();
    const segments = useSegmentOptions(listId);

    async function create() {
        if (!listId) return;
        setError(null);
        setSaving(true);
        const result = await crmSend<CampaignWire>(
            apiUrl('/crm/marketing/campaigns'),
            'POST',
            { label: label.trim(), listId, segmentId: segmentId === WHOLE_LIST ? null : segmentId },
            t('crm.marketing.campaigns.form.failed'),
        );
        setSaving(false);
        if (!result.ok) {
            setError(result.message);
            return;
        }
        onCreated(result.body);
    }

    const title = t('crm.marketing.campaigns.form.title');
    const description = t('crm.marketing.campaigns.form.description');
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
                        <Input id="crm-marketing-campaign-label" value={label} maxLength={200} onChange={(e) => setLabel(e.target.value)} />
                    </FormField>
                    <FormField label={t('crm.marketing.campaigns.form.list')}>
                        <Combobox
                            matchTriggerWidth
                            options={lists.options}
                            selected={lists.options.find((o) => o.value === listId) ?? null}
                            setSelected={(o) => {
                                setListId(o?.value ?? null);
                                setSegmentId(WHOLE_LIST);
                            }}
                            placeholder={t('crm.marketing.campaigns.form.listPlaceholder')}
                            id="crm-marketing-campaign-list"
                        />
                    </FormField>
                    {!lists.loading && !lists.failed && lists.options.length === 0 && (
                        <InlineNotice variant="info" id="crm-marketing-campaign-no-list">
                            {t('crm.marketing.campaigns.form.listsNone')}
                        </InlineNotice>
                    )}
                    {listId && (
                        <FormField label={t('crm.marketing.campaigns.form.segment')} description={t('crm.marketing.campaigns.form.segmentHint')}>
                            <Combobox
                                hideSearch
                                matchTriggerWidth
                                options={segments.options}
                                selected={segments.options.find((o) => o.value === segmentId) ?? null}
                                setSelected={(o) => setSegmentId(o?.value ?? WHOLE_LIST)}
                                id="crm-marketing-campaign-segment"
                            />
                        </FormField>
                    )}
                    {(lists.failed || segments.failed) && (
                        <InlineNotice variant="error" id="crm-marketing-campaign-read-failed">
                            {t('crm.common.loadFailed')}
                        </InlineNotice>
                    )}
                    {error && (
                        <InlineNotice variant="error" id="crm-marketing-campaign-error">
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
                        onClick={() => void create()}
                        disabled={saving || label.trim().length === 0 || !listId}
                        loading={saving}
                        id="crm-marketing-campaign-create"
                    >
                        {t('crm.marketing.campaigns.form.create')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
