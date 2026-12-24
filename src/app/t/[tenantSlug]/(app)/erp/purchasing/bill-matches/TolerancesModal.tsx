'use client';

/**
 * How far a bill may differ before a person reviews it (Inflect Business
 * P25.3d1). Zero, the start, lets nothing pass by itself. A change applies to
 * the comparisons made after it; one already made keeps its own tolerances.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import type { ErpPurchasingPolicyView } from '@/app-layer/usecases/erp/supplier-terms';
import type { Wire } from '@/lib/erp/ledger-ui';
import { basisPointsInput, hundredthsForInput, minorInput } from '@/lib/erp/purchasing-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { usePurchasingT } from '../_shared/use-purchasing-ui';

export function TolerancesModal({
    policy,
    onClose,
    onDone,
    onStale,
}: {
    policy: Wire<ErpPurchasingPolicyView>;
    onClose: () => void;
    onDone: () => void;
    onStale: () => void;
}) {
    const t = usePurchasingT();
    const apiUrl = useTenantApiUrl();
    const [quantity, setQuantity] = useState(hundredthsForInput(policy.quantityToleranceBp));
    const [price, setPrice] = useState(hundredthsForInput(policy.priceToleranceBp));
    const [amount, setAmount] = useState(hundredthsForInput(policy.amountToleranceMinor));
    // The version the figures in the form came from: a newer one asks the person to look again.
    const [readVersion] = useState(policy.version);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function submit() {
        const quantityToleranceBp = basisPointsInput(quantity);
        const priceToleranceBp = basisPointsInput(price);
        const amountToleranceMinor = minorInput(amount);
        if (quantityToleranceBp === null || priceToleranceBp === null) {
            setError(t('tolerances.needPercent'));
            return;
        }
        if (amountToleranceMinor === null) {
            setError(t('tolerances.needAmount'));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await erpSend(
            apiUrl('/erp/purchasing/policy'),
            { expectedVersion: readVersion, quantityToleranceBp, priceToleranceBp, amountToleranceMinor },
            t('common.actFailed'),
            'PUT',
        );
        setSaving(false);
        if (result.ok) return onDone();
        setError(result.reason === 'ERP_STALE_VERSION' ? t('common.staleReopen') : result.message);
        if (result.status === 409) onStale();
    }

    const title = t('tolerances.title');
    const description = t('tolerances.description');
    const fields = [
        { key: 'quantity', value: quantity, set: setQuantity },
        { key: 'price', value: price, set: setPrice },
        { key: 'amount', value: amount, set: setAmount },
    ];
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
                <div className="space-y-default">
                    {fields.map((f) => (
                        <FormField key={f.key} label={t(`tolerances.${f.key}`)} description={t(`tolerances.${f.key}Hint`)} required>
                            <Input
                                id={`erp-purchasing-tolerance-${f.key}`}
                                inputMode="decimal"
                                autoComplete="off"
                                maxLength={12}
                                value={f.value}
                                onChange={(e) => f.set(e.target.value)}
                            />
                        </FormField>
                    ))}
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="erp-purchasing-tolerances-error">
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('common.back')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="erp-purchasing-tolerances-save">
                        {t('tolerances.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
