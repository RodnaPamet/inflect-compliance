'use client';

/**
 * Connect a bank feed under a consent (Inflect Business P20.3c). The consent
 * names where it was given and its last day, and it is for reading alone: a
 * feed can never pay. The one bank that answers today is a synthetic one,
 * and the dialog says so before anything is connected.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { addUtcDays, parseYMD, startOfUtcDay, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { ERP_BANK_CONSENT_MAX_DAYS } from '@/lib/erp/bank-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import type { BankFeedWire } from './BankAccountClient';

export function ConnectFeedModal({ bankAccountId, open, onClose, onConnected }: { bankAccountId: string; open: boolean; onClose: () => void; onConnected: (feed: BankFeedWire) => void }) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const [reference, setReference] = useState('');
    const [expiresOn, setExpiresOn] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    if (open && !wasOpen) {
        setWasOpen(true);
        setReference('');
        setExpiresOn('');
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    async function submit() {
        const consentReference = reference.trim();
        if (!consentReference || !expiresOn) {
            setError(t(consentReference ? 'erp.bank.feed.need.expires' : 'erp.bank.feed.need.reference'));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await erpSend<BankFeedWire>(
            apiUrl(`/erp/bank-accounts/${bankAccountId}/feed`),
            { provider: 'SYNTHETIC', consentReference, consentExpiresOn: expiresOn },
            t('erp.bank.feed.connectFailed'),
        );
        setSaving(false);
        if (result.ok) onConnected(result.body);
        else setError(result.message);
    }

    const today = startOfUtcDay(new Date());
    const title = t('erp.bank.feed.connectTitle');
    const description = t('erp.bank.feed.connectDesc');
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
                    <InlineNotice variant="info" id="erp-bank-feed-synthetic">
                        {t('erp.bank.feed.synthetic')}
                    </InlineNotice>
                    <FormField label={t('erp.bank.feed.consentReference')} description={t('erp.bank.feed.consentReferenceDesc')} required>
                        <Input id="erp-bank-feed-reference" value={reference} maxLength={120} autoComplete="off" onChange={(e) => setReference(e.target.value)} />
                    </FormField>
                    <FormField label={t('erp.bank.feed.consentExpires')} description={t('erp.bank.feed.consentExpiresDesc', { days: ERP_BANK_CONSENT_MAX_DAYS })} required>
                        <DatePicker
                            id="erp-bank-feed-expires"
                            className="w-full"
                            align="start"
                            value={parseYMD(expiresOn)}
                            onChange={(next) => setExpiresOn(toYMD(next) ?? '')}
                            disabledDays={[{ before: addUtcDays(today, 1) }, { after: addUtcDays(today, ERP_BANK_CONSENT_MAX_DAYS) }]}
                        />
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="erp-bank-feed-connect-error">
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('erp.bank.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="erp-bank-feed-connect-save">
                        {t('erp.bank.feed.connectConfirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
