'use client';

/**
 * Hold a queued finance entry for review (Inflect Business P06.3d): a closed
 * reason and a note (`OTHER` needs one). The deal's owner, a sales manager or
 * finance holds; only finance releases. The hold names the version on screen
 * and one command id per opening, so a stale page is refused and a retry
 * holds once.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import { crmSend } from '@/lib/crm/send';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmT } from '../_shared/use-crm-ui';
import { newQuoteCommandId } from '../quotes/quote-ui';
import { holdBody, INTENT_HOLD_REASON_VALUES, type IntentWire } from './finance-ui';

export function HoldIntentModal({
    intent,
    open,
    onClose,
    onDone,
    onStale,
}: {
    intent: Pick<IntentWire, 'id' | 'version'>;
    open: boolean;
    onClose: () => void;
    onDone: () => void;
    /** The entry changed since it was read: the sheet reads it again. */
    onStale: () => void;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const [reasonCode, setReasonCode] = useState<string | null>(null);
    const [note, setNote] = useState('');
    const [commandId, setCommandId] = useState<string>(() => newQuoteCommandId('crm-intent-hold'));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    if (open && !wasOpen) {
        setWasOpen(true);
        setReasonCode(null);
        setNote('');
        setCommandId(newQuoteCommandId('crm-intent-hold'));
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    const reasonOptions: ComboboxOption[] = INTENT_HOLD_REASON_VALUES.map((r) => ({ value: r, label: t(`crm.finance.holdReason.${r}`) }));

    async function submit() {
        const built = holdBody({ reasonCode, note }, intent.version, commandId);
        if (!built.ok) {
            setError(t(`crm.finance.hold.need.${built.missing}`));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await crmSend(apiUrl(`/crm/finance/intents/${intent.id}/hold`), 'POST', built.body, t('crm.finance.hold.failed'));
        setSaving(false);
        if (!result.ok) {
            setError(result.reason === 'CRM_STALE_VERSION' ? t('crm.finance.stale') : result.message);
            if (result.reason === 'CRM_STALE_VERSION') onStale();
            return;
        }
        onDone();
    }

    const title = t('crm.finance.hold.title');
    const description = t('crm.finance.hold.description');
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
                    <FormField label={t('crm.finance.field.holdReason')} required>
                        <Combobox
                            hideSearch
                            id="crm-finance-hold-reason"
                            options={reasonOptions}
                            selected={reasonOptions.find((o) => o.value === reasonCode) ?? null}
                            setSelected={(o) => setReasonCode(o?.value ?? null)}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full' }}
                            caret
                        />
                    </FormField>
                    <FormField label={t('crm.finance.field.note')} required={reasonCode === 'OTHER'}>
                        <Textarea id="crm-finance-hold-note" value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={2000} />
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-finance-hold-error">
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
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="crm-finance-hold-confirm">
                        {t('crm.finance.hold.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
