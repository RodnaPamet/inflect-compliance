'use client';

/**
 * Release a held finance entry back to the queue (Inflect Business P06.3d):
 * finance only, with an optional note. The release names the version on
 * screen and one command id per opening, so a stale page is refused and a
 * retry releases once.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import { crmSend } from '@/lib/crm/send';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmT } from '../_shared/use-crm-ui';
import { newQuoteCommandId } from '../quotes/quote-ui';
import { releaseBody, type IntentWire } from './finance-ui';

export function ReleaseIntentModal({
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
    const [note, setNote] = useState('');
    const [commandId, setCommandId] = useState<string>(() => newQuoteCommandId('crm-intent-release'));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    if (open && !wasOpen) {
        setWasOpen(true);
        setNote('');
        setCommandId(newQuoteCommandId('crm-intent-release'));
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    async function submit() {
        setSaving(true);
        setError(null);
        const result = await crmSend(
            apiUrl(`/crm/finance/intents/${intent.id}/release`),
            'POST',
            releaseBody({ note }, intent.version, commandId),
            t('crm.finance.release.failed'),
        );
        setSaving(false);
        if (!result.ok) {
            setError(result.reason === 'CRM_STALE_VERSION' ? t('crm.finance.stale') : result.message);
            if (result.reason === 'CRM_STALE_VERSION') onStale();
            return;
        }
        onDone();
    }

    const title = t('crm.finance.release.title');
    const description = t('crm.finance.release.description');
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
                    <FormField label={t('crm.finance.field.note')}>
                        <Textarea id="crm-finance-release-note" value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={2000} />
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-finance-release-error">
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
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="crm-finance-release-confirm">
                        {t('crm.finance.release.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
