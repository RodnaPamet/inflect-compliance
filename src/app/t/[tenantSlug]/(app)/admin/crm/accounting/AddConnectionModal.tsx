'use client';

/**
 * Adds a connection to an accounting book (Inflect Business P07.2b): a
 * provider and finance's name for it, nothing else. No credential field
 * exists: the synthetic test company answers inside Inflect, and a real
 * provider stays unreachable from this deployment. The connection starts
 * unchecked, with issuing off; the dialog stays open on a refusal so the
 * name typed is not lost.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { crmSend } from '@/lib/crm/send';
import { ACCOUNTING_PROVIDER_VALUES, type AccountingProviderValue } from '@/lib/crm/accounting/screens';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { CONNECTION_LABEL_MAX, CONNECTIONS_PATH, createConnectionBody, type ConnectionDetailWire } from './accounting-settings-ui';

export function AddConnectionModal({
    onClose,
    onAdded,
}: {
    onClose: () => void;
    onAdded: (connection: ConnectionDetailWire) => void;
}) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const [chosenProvider, setChosenProvider] = useState<AccountingProviderValue | null>('FIXTURE');
    const [label, setLabel] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function save() {
        const built = createConnectionBody({ provider: chosenProvider, connectionLabel: label });
        if (!built.ok) {
            setError(built.missing === 'provider' ? t('crm.settings.accounting.needProvider') : t('crm.settings.nameRequired'));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await crmSend<ConnectionDetailWire>(apiUrl(CONNECTIONS_PATH), 'POST', built.body, t('crm.settings.saveFailed'));
        setSaving(false);
        if (result.ok) onAdded(result.body);
        else setError(result.message);
    }

    const title = t('crm.settings.accounting.addTitle');
    const description = t('crm.settings.accounting.addBody');
    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <form
                    className="space-y-default"
                    onSubmit={(e) => {
                        e.preventDefault();
                        void save();
                    }}
                >
                    <FormField label={t('crm.settings.accounting.providerLabel')} required>
                        <RadioGroup
                            value={chosenProvider ?? ''}
                            onValueChange={(v) => setChosenProvider((ACCOUNTING_PROVIDER_VALUES as readonly string[]).includes(v) ? (v as AccountingProviderValue) : null)}
                            className="space-y-compact"
                            id="crm-accounting-provider"
                        >
                            {ACCOUNTING_PROVIDER_VALUES.map((value) => (
                                <label key={value} className="flex cursor-pointer items-start gap-compact text-sm">
                                    <RadioGroupItem value={value} id={`crm-accounting-provider-${value}`} />
                                    <span className="space-y-tight">
                                        <span className="block font-medium text-content-default">
                                            {t(`crm.settings.accounting.providerName.${value}` as Parameters<typeof t>[0])}
                                        </span>
                                        <span className="block text-content-muted">
                                            {t(`crm.settings.accounting.providerHint.${value}` as Parameters<typeof t>[0])}
                                        </span>
                                    </span>
                                </label>
                            ))}
                        </RadioGroup>
                    </FormField>
                    <FormField label={t('crm.settings.accounting.labelField')} required>
                        <Input
                            id="crm-accounting-label"
                            value={label}
                            maxLength={CONNECTION_LABEL_MAX}
                            autoComplete="off"
                            onChange={(e) => setLabel(e.target.value)}
                        />
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-accounting-add-error">
                            {error}
                        </p>
                    )}
                </form>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void save()} disabled={saving} loading={saving} id="crm-accounting-add-save">
                        {t('crm.settings.accounting.addSave')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
