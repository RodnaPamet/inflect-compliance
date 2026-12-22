'use client';

/**
 * Turn a suggestion into one draft order (Inflect Business P25.3d1), at the
 * supplier's terms. The day it is expected may be left to the supplier's lead
 * time. Pressing twice, or two people at once, makes one order.
 */
import { useState } from 'react';
import { useLocale } from 'next-intl';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import type { ErpReorderProposalView } from '@/app-layer/usecases/erp/reorder-proposals';
import type { Wire } from '@/lib/erp/ledger-ui';
import { quantityText } from '@/lib/erp/purchasing-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { usePurchasingT } from '../_shared/use-purchasing-ui';

export function OrderProposalModal({
    proposal,
    open,
    onClose,
    onDone,
    onStale,
}: {
    proposal: Wire<ErpReorderProposalView>;
    open: boolean;
    onClose: () => void;
    onDone: () => void;
    onStale: () => void;
}) {
    const t = usePurchasingT();
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const [expectedDay, setExpectedDay] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    if (open && !wasOpen) {
        setWasOpen(true);
        setExpectedDay('');
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    async function submit() {
        setSaving(true);
        setError(null);
        const result = await erpSend(
            apiUrl(`/erp/purchasing/reorder-proposals/${proposal.id}/order`),
            { expectedVersion: proposal.version, ...(expectedDay ? { expectedDay } : {}) },
            t('common.actFailed'),
        );
        setSaving(false);
        if (result.ok) return onDone();
        setError(result.reason === 'ERP_STALE_VERSION' ? t('common.stale') : result.message);
        if (result.status === 409) onStale();
    }

    const title = t('proposalOrder.title', { proposal: proposal.proposalLabel });
    const description = t('proposalOrder.description', {
        quantity: quantityText(proposal.orderQuantityText, locale),
        unit: proposal.orderUnitCode,
        item: proposal.item.itemLabel,
        supplier: proposal.supplier.legalName,
    });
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
                    <FormField label={t('field.expectedDay')} description={t('proposalOrder.expectedHint')}>
                        <DatePicker
                            id="erp-reorder-order-expected"
                            className="w-full"
                            align="start"
                            value={parseYMD(expectedDay)}
                            onChange={(next) => setExpectedDay(toYMD(next) ?? '')}
                        />
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="erp-reorder-order-error">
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
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="erp-reorder-order-submit">
                        {t('proposalOrder.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
