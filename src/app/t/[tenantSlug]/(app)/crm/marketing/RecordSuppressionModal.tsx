'use client';

/**
 * Stop writing to an address (Inflect Business P09.1b): the address and why.
 * The address is sent in the body, kept only as a keyed hash and shown back
 * as its first character and domain. An address already stopped stays as it
 * is, and the window says so. Only a sales manager can lift a stop.
 */
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { crmSend } from '../_shared/crm-ui';
import { useCrmT } from '../_shared/use-crm-ui';
import { SUPPRESSION_MANUAL_CODES, type SuppressionManualCode, type SuppressionWire } from './marketing-ui';

export function RecordSuppressionModal({ onClose, onRecorded }: { onClose: () => void; onRecorded: (replayed: boolean) => void }) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const [address, setAddress] = useState('');
    const [code, setCode] = useState<SuppressionManualCode>('REQUESTED');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const options: ComboboxOption[] = useMemo(
        () => SUPPRESSION_MANUAL_CODES.map((c) => ({ value: c, label: t(`crm.marketing.suppressionCode.${c}`) })),
        [t],
    );

    async function record() {
        setError(null);
        setSaving(true);
        const result = await crmSend<{ suppression: SuppressionWire; replayed: boolean }>(
            apiUrl('/crm/marketing/suppressions'),
            'POST',
            { address: address.trim(), code },
            t('crm.marketing.suppressions.form.failed'),
        );
        setSaving(false);
        if (!result.ok) {
            setError(result.message);
            return;
        }
        onRecorded(result.body.replayed);
    }

    const title = t('crm.marketing.suppressions.form.title');
    const description = t('crm.marketing.suppressions.form.description');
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
                    <FormField label={t('crm.marketing.suppressions.form.address')}>
                        <Input
                            id="crm-marketing-suppression-address"
                            type="email"
                            inputMode="email"
                            autoComplete="off"
                            value={address}
                            maxLength={320}
                            onChange={(e) => setAddress(e.target.value)}
                        />
                    </FormField>
                    <FormField label={t('crm.marketing.suppressions.form.code')}>
                        <Combobox
                            hideSearch
                            matchTriggerWidth
                            options={options}
                            selected={options.find((o) => o.value === code) ?? null}
                            setSelected={(o) => {
                                if (o && (SUPPRESSION_MANUAL_CODES as readonly string[]).includes(o.value)) setCode(o.value as SuppressionManualCode);
                            }}
                            id="crm-marketing-suppression-code"
                        />
                    </FormField>
                    {error && (
                        <InlineNotice variant="error" id="crm-marketing-suppression-error">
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
                        onClick={() => void record()}
                        disabled={saving || address.trim().length === 0}
                        loading={saving}
                        id="crm-marketing-suppression-record"
                    >
                        {t('crm.marketing.suppressions.form.record')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
