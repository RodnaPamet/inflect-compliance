'use client';

/**
 * Connects the workspace's stock system (Inflect Business P10.2b): a
 * provider and a name for it, nothing else. The choices are the ones the server
 * offers the workspace now: ERP's inventory only while it holds ERP too (P25.3c).
 * No credential field exists: each answers inside Inflect, and CRM only reads it. One
 * connection is in use at a time, so a second is refused until the first is
 * stopped; the dialog stays open on a refusal so the name typed is not lost.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { crmSend } from '@/lib/crm/send';
import { STOCK_CONNECTIONS_PATH } from '@/lib/crm/stock/screens';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import {
    STOCK_LABEL_MAX,
    createStockConnectionBody,
    type StockConnectionDetailWire,
    type StockProviderValue,
} from './stock-settings-ui';

export function AddStockConnectionModal({
    offered,
    onClose,
    onAdded,
}: {
    /** The stock systems the server offers this workspace now. */
    offered: readonly StockProviderValue[];
    onClose: () => void;
    onAdded: (connection: StockConnectionDetailWire) => void;
}) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const [chosenProvider, setChosenProvider] = useState<StockProviderValue | null>(offered[0] ?? null);
    const [label, setLabel] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function save() {
        const built = createStockConnectionBody({ provider: chosenProvider, connectionLabel: label });
        if (!built.ok) {
            setError(built.missing === 'provider' ? t('crm.settings.stock.needProvider') : t('crm.settings.nameRequired'));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await crmSend<StockConnectionDetailWire>(apiUrl(STOCK_CONNECTIONS_PATH), 'POST', built.body, t('crm.settings.saveFailed'));
        setSaving(false);
        if (result.ok) onAdded(result.body);
        else setError(result.message);
    }

    const title = t('crm.settings.stock.addTitle');
    const description = t('crm.settings.stock.addBody');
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
                    <FormField label={t('crm.settings.stock.providerLabel')} required>
                        <RadioGroup
                            value={chosenProvider ?? ''}
                            onValueChange={(v) => setChosenProvider(offered.find((value) => value === v) ?? null)}
                            className="space-y-compact"
                            id="crm-stock-provider"
                        >
                            {offered.map((value) => (
                                <label key={value} className="flex cursor-pointer items-start gap-compact text-sm">
                                    <RadioGroupItem value={value} id={`crm-stock-provider-${value}`} />
                                    <span className="space-y-tight">
                                        <span className="block font-medium text-content-default">
                                            {t(`crm.settings.stock.providerName.${value}` as Parameters<typeof t>[0])}
                                        </span>
                                        <span className="block text-content-muted">
                                            {t(`crm.settings.stock.providerHint.${value}` as Parameters<typeof t>[0])}
                                        </span>
                                    </span>
                                </label>
                            ))}
                        </RadioGroup>
                    </FormField>
                    <FormField label={t('crm.settings.stock.labelField')} required>
                        <Input
                            id="crm-stock-label"
                            value={label}
                            maxLength={STOCK_LABEL_MAX}
                            autoComplete="off"
                            onChange={(e) => setLabel(e.target.value)}
                        />
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-stock-add-error">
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
                    <Button variant="primary" onClick={() => void save()} disabled={saving} loading={saving} id="crm-stock-add-save">
                        {t('crm.settings.stock.addSave')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
