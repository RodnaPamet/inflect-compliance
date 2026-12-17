'use client';

/**
 * Attach the invoice an instruction became (Inflect Business P07.1b): who
 * issued it, its number in their system and the day it carries, as finance
 * reads them on the invoice. Only finance attaches, and only to an entry it
 * handed off.
 *
 * The server decides what the number does: the first one attaches, the same
 * one again changes nothing, and a different one, or one already on another
 * entry, is kept and waits for a review, never replacing what is attached.
 * The dialog names the version on screen and one command id per opening, so
 * a stale page is refused and a retry records once.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import { crmSend } from '@/lib/crm/send';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmT } from '../_shared/use-crm-ui';
import { newQuoteCommandId } from '../quotes/quote-ui';
import {
    referenceBody,
    REFERENCE_ISSUER_MAX,
    REFERENCE_NOTE_MAX,
    REFERENCE_NUMBER_MAX,
    type IntentWire,
    type LinkWire,
} from './finance-ui';

/** Today in the reader's own calendar, as the picker's `YYYY-MM-DD`. */
function localToday(): string {
    const now = new Date();
    return toYMD(new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()))) ?? '';
}

export function ReferenceModal({
    intent,
    open,
    onClose,
    onDone,
    onStale,
}: {
    intent: Pick<IntentWire, 'id' | 'version'>;
    open: boolean;
    onClose: () => void;
    /** Recorded: the sheet reads the entry again and says what the number did. */
    onDone: (outcome: 'LINKED' | 'UNCHANGED' | 'IN_REVIEW') => void;
    /** The entry changed since it was read: the sheet reads it again. */
    onStale: () => void;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const [issuer, setIssuer] = useState('');
    const [reference, setReference] = useState('');
    const [day, setDay] = useState('');
    const [note, setNote] = useState('');
    const [commandId, setCommandId] = useState<string>(() => newQuoteCommandId('crm-invoice-ref'));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    if (open && !wasOpen) {
        setWasOpen(true);
        setIssuer('');
        setReference('');
        setDay(localToday());
        setNote('');
        setCommandId(newQuoteCommandId('crm-invoice-ref'));
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    async function submit() {
        const built = referenceBody({ issuer, reference, day, note }, intent.version, commandId);
        if (!built.ok) {
            setError(t(`crm.finance.attach.need.${built.missing}`));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await crmSend<{ outcome: 'LINKED' | 'UNCHANGED' | 'IN_REVIEW'; link: LinkWire }>(
            apiUrl(`/crm/finance/intents/${intent.id}/references`),
            'POST',
            built.body,
            t('crm.finance.attach.failed'),
        );
        setSaving(false);
        if (!result.ok) {
            setError(result.reason === 'CRM_STALE_VERSION' ? t('crm.finance.stale') : result.message);
            if (result.reason === 'CRM_STALE_VERSION') onStale();
            return;
        }
        onDone(result.body.outcome);
    }

    const title = t('crm.finance.attach.title');
    const description = t('crm.finance.attach.description');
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
                    <FormField label={t('crm.finance.field.issuer')} required description={t('crm.finance.attach.issuerHint')}>
                        <Input id="crm-finance-attach-issuer" value={issuer} onChange={(e) => setIssuer(e.target.value)} maxLength={REFERENCE_ISSUER_MAX} />
                    </FormField>
                    <FormField label={t('crm.finance.field.invoiceNumber')} required>
                        <Input
                            id="crm-finance-attach-number"
                            value={reference}
                            onChange={(e) => setReference(e.target.value)}
                            maxLength={REFERENCE_NUMBER_MAX}
                        />
                    </FormField>
                    <FormField label={t('crm.finance.field.invoiceDate')} required>
                        <DatePicker
                            id="crm-finance-attach-date"
                            className="w-full"
                            align="start"
                            value={parseYMD(day)}
                            onChange={(next) => setDay(toYMD(next) ?? '')}
                            disabledDays={{ after: new Date() }}
                        />
                    </FormField>
                    <FormField label={t('crm.finance.field.note')}>
                        <Textarea id="crm-finance-attach-note" value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={REFERENCE_NOTE_MAX} />
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-finance-attach-error">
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
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="crm-finance-attach-confirm">
                        {t('crm.finance.attach.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
