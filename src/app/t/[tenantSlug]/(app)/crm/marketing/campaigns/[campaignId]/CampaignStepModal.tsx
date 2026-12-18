'use client';

/**
 * The campaign steps that ask first (Inflect Business P09.2b). Freezing says
 * how many people can be reached now, because the frozen list is all that
 * will ever be written to; starting says how many will be sent to; a return
 * and a cancellation take a reason from the server's closed list. The window
 * keeps one command id while it is open, so sending it again after a lost
 * answer replays the first one rather than taking the step twice.
 */
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Modal } from '@/components/ui/modal';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { crmSend } from '../../../_shared/crm-ui';
import { useCrmT } from '../../../_shared/use-crm-ui';
import {
    CAMPAIGN_CANCEL_CODES,
    CAMPAIGN_RETURN_CODES,
    campaignAudiencePath,
    newCampaignCommandId,
    type AudienceWire,
    type CampaignAskedStep,
    type CampaignDetailWire,
} from '../../marketing-ui';

export type CampaignStepOutcome = { kind: 'done'; step: CampaignAskedStep } | { kind: 'stale' };

/** The reasons a step is given with, or none. */
function codesOf(step: CampaignAskedStep): readonly string[] {
    if (step === 'RETURN') return CAMPAIGN_RETURN_CODES;
    if (step === 'CANCEL') return CAMPAIGN_CANCEL_CODES;
    return [];
}

export function CampaignStepModal({
    step,
    detail,
    marketer,
    onClose,
    onDone,
}: {
    step: CampaignAskedStep;
    detail: CampaignDetailWire;
    marketer: boolean;
    onClose: () => void;
    onDone: (outcome: CampaignStepOutcome) => void | Promise<void>;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const { campaign } = detail;
    const [commandId] = useState(() => newCampaignCommandId(`crm-campaign-${step.toLowerCase()}`));
    const codes = codesOf(step);
    const [code, setCode] = useState<string | null>(codes[0] ?? null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // Who would be reached now, for a marketer about to freeze: the read a frozen list is taken from.
    const live = useTenantSWR<AudienceWire>(step === 'FREEZE' && marketer ? campaignAudiencePath(campaign.id) : null);
    const options: ComboboxOption[] = useMemo(
        () => codes.map((c) => ({ value: c, label: t(`crm.marketing.campaign.code.${step}.${c}`) })),
        [codes, step, t],
    );

    async function take() {
        setError(null);
        setSaving(true);
        const result =
            step === 'FREEZE'
                ? await crmSend<unknown>(
                      apiUrl(`/crm/marketing/campaigns/${campaign.id}/freeze`),
                      'POST',
                      { expectedVersion: campaign.version, commandId },
                      t('crm.marketing.campaign.decisionFailed'),
                  )
                : await crmSend<unknown>(
                      apiUrl(`/crm/marketing/campaigns/${campaign.id}/decisions`),
                      'POST',
                      { kind: step, expectedVersion: campaign.version, commandId, ...(codes.length > 0 ? { code } : {}) },
                      t('crm.marketing.campaign.decisionFailed'),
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
        await onDone({ kind: 'done', step });
    }

    const eligible = detail.audience?.eligibleCount ?? 0;
    const title = t(`crm.marketing.campaign.ask.${step}.title`);
    const description =
        step === 'START'
            ? t('crm.marketing.campaign.ask.START.description', {
                  count: eligible,
                  bg: detail.audience?.eligibleByLanguage.bg ?? 0,
                  en: detail.audience?.eligibleByLanguage.en ?? 0,
              })
            : t(`crm.marketing.campaign.ask.${step}.description`);
    const danger = step === 'CANCEL';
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
                    {step === 'FREEZE' && (
                        <p className="text-sm text-content-default" id="crm-marketing-campaign-freeze-count" aria-live="polite">
                            {live.data
                                ? t('crm.marketing.campaign.ask.FREEZE.now', { eligible: live.data.eligible, candidates: live.data.candidates })
                                : live.error
                                  ? t('crm.marketing.audience.failed')
                                  : t('crm.marketing.audience.reading')}
                        </p>
                    )}
                    {(step === 'START' || step === 'FREEZE') && (
                        <p className="text-xs text-content-muted">{t('crm.marketing.campaign.sinkOnly')}</p>
                    )}
                    {codes.length > 0 && (
                        <FormField label={t('crm.marketing.campaign.ask.reason')}>
                            <Combobox
                                hideSearch
                                matchTriggerWidth
                                options={options}
                                selected={options.find((o) => o.value === code) ?? null}
                                setSelected={(o) => {
                                    if (o && codes.includes(o.value)) setCode(o.value);
                                }}
                                id="crm-marketing-campaign-step-code"
                            />
                        </FormField>
                    )}
                    {error && (
                        <InlineNotice variant="error" id="crm-marketing-campaign-step-error">
                            {error}
                        </InlineNotice>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {danger ? t('crm.marketing.campaign.ask.CANCEL.keep') : t('crm.common.cancel')}
                    </Button>
                    <Button
                        variant={danger ? 'destructive' : 'primary'}
                        onClick={() => void take()}
                        disabled={saving || (codes.length > 0 && code === null) || (step === 'START' && eligible < 1)}
                        loading={saving}
                        id="crm-marketing-campaign-step-confirm"
                    >
                        {t(`crm.marketing.campaign.ask.${step}.confirm`)}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
