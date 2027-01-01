'use client';

/**
 * Decide the invoice number an entry waits on (Inflect Business P07.1b):
 * keep it, which replaces the number attached before or records that the two
 * entries are different invoices, or dismiss it, which leaves what was
 * attached. Each takes a reason the server accepts for this review (an
 * "another reason" needs a note). One ERP voided meanwhile can only be
 * dismissed. Only finance decides; the dialog names the
 * version on screen and one command id per opening.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Modal } from '@/components/ui/modal';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import { crmSend } from '@/lib/crm/send';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmT } from '../_shared/use-crm-ui';
import { newQuoteCommandId } from '../quotes/quote-ui';
import {
    REFERENCE_NOTE_MAX,
    reviewBody,
    reviewReasonOptions,
    type IntentWire,
    type LinkWire,
    type ReviewDecisionValue,
} from './finance-ui';

const DECISIONS: ReviewDecisionValue[] = ['CONFIRM', 'DISMISS'];

export function ReviewDecisionModal({
    intent,
    link,
    voided,
    open,
    onClose,
    onDone,
    onStale,
}: {
    intent: Pick<IntentWire, 'id' | 'version'>;
    link: Pick<LinkWire, 'id' | 'reviewReasonCode' | 'externalIssuer' | 'externalReference'>;
    /** ERP voided it while it waited: it can only be dismissed. */
    voided: boolean;
    open: boolean;
    onClose: () => void;
    onDone: () => void;
    /** The entry changed since it was read: the sheet reads it again. */
    onStale: () => void;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const [decision, setDecision] = useState<ReviewDecisionValue | null>(null);
    const [reasonCode, setReasonCode] = useState<string | null>(null);
    const [note, setNote] = useState('');
    const [commandId, setCommandId] = useState<string>(() => newQuoteCommandId('crm-invoice-review'));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    if (open && !wasOpen) {
        setWasOpen(true);
        setDecision(null);
        setReasonCode(null);
        setNote('');
        setCommandId(newQuoteCommandId('crm-invoice-review'));
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    const reasonOptions: ComboboxOption[] = reviewReasonOptions(decision, link.reviewReasonCode).map((r) => ({
        value: r,
        label: t(`crm.finance.decisionReason.${r}`),
    }));

    async function submit() {
        const built = reviewBody({ decision, reasonCode, note }, link, intent.version, commandId);
        if (!built.ok) {
            setError(t(`crm.finance.review.need.${built.missing}`));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await crmSend(apiUrl(`/crm/finance/intents/${intent.id}/review`), 'POST', built.body, t('crm.finance.review.failed'));
        setSaving(false);
        if (!result.ok) {
            setError(result.reason === 'CRM_STALE_VERSION' ? t('crm.finance.stale') : result.message);
            if (result.reason === 'CRM_STALE_VERSION') onStale();
            return;
        }
        onDone();
    }

    const title = t('crm.finance.review.title');
    const description = t('crm.finance.review.description', { issuer: link.externalIssuer, reference: link.externalReference });
    return (
        <Modal
            showModal={open}
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    {link.reviewReasonCode && (
                        <p className="text-sm text-content-muted" id="crm-finance-review-why">
                            {t(`crm.finance.reviewReason.${link.reviewReasonCode}`)}
                        </p>
                    )}
                    {voided && (
                        <InlineNotice variant="warning" id="crm-finance-review-voided">
                            {t('crm.finance.review.voidedInErp')}
                        </InlineNotice>
                    )}
                    <FormField label={t('crm.finance.field.decision')} required>
                        <RadioGroup
                            id="crm-finance-review-decision"
                            aria-label={t('crm.finance.field.decision')}
                            className="space-y-1.5"
                            value={decision ?? ''}
                            onValueChange={(v) => {
                                setDecision(v === 'CONFIRM' || v === 'DISMISS' ? v : null);
                                setReasonCode(null);
                            }}
                        >
                            {DECISIONS.filter((d) => !voided || d === 'DISMISS').map((d) => (
                                <label key={d} className="flex items-start gap-compact text-sm">
                                    <RadioGroupItem value={d} id={`crm-finance-review-decision-${d.toLowerCase()}`} size="sm" className="mt-0.5" />
                                    <span>
                                        <span className="block font-medium text-content-default">{t(`crm.finance.review.decision.${d}`)}</span>
                                        <span className="block text-content-muted">{t(`crm.finance.review.decisionHint.${d}`)}</span>
                                    </span>
                                </label>
                            ))}
                        </RadioGroup>
                    </FormField>
                    {decision && (
                        <FormField label={t('crm.finance.field.decisionReason')} required>
                            <Combobox
                                hideSearch
                                id="crm-finance-review-reason"
                                options={reasonOptions}
                                selected={reasonOptions.find((o) => o.value === reasonCode) ?? null}
                                setSelected={(o) => setReasonCode(o?.value ?? null)}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-full' }}
                                caret
                            />
                        </FormField>
                    )}
                    <FormField label={t('crm.finance.field.note')} required={reasonCode === 'OTHER'}>
                        <Textarea id="crm-finance-review-note" value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={REFERENCE_NOTE_MAX} />
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-finance-review-error">
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="crm-finance-review-confirm">
                        {t('crm.finance.review.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
