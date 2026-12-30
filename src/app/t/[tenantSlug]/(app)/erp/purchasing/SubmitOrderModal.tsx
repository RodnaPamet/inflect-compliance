'use client';

/**
 * Ask somebody to approve a draft (Inflect Business P25.3d1). The approver is
 * another person who may approve purchases, neither who wrote the order or its
 * last edit nor who submits it, and gets one task about it.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import type { ErpPurchasingDesk } from '@/app-layer/usecases/erp/purchasing-screens';
import type { Wire } from '@/lib/erp/ledger-ui';
import { wrotePurchaseOrder } from '@/lib/erp/purchase-author';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { Picker } from './_shared/Picker';
import { usePurchasingT } from './_shared/use-purchasing-ui';

export function SubmitOrderModal({
    desk,
    order,
    open,
    onClose,
    onDone,
    onStale,
}: {
    desk: Wire<ErpPurchasingDesk>;
    order: { id: string; orderLabel: string; version: number; createdByUserId: string; revision: number; revisedByUserId: string | null };
    open: boolean;
    onClose: () => void;
    onDone: () => void;
    onStale: () => void;
}) {
    const t = usePurchasingT();
    const apiUrl = useTenantApiUrl();
    const [approverUserId, setApproverUserId] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    const approvers = desk.approvers
        .filter((p) => p.id !== desk.userId && !wrotePurchaseOrder(p.id, order))
        .map((p) => ({ value: p.id, label: p.label }));

    if (open && !wasOpen) {
        setWasOpen(true);
        setApproverUserId(approvers.length === 1 ? approvers[0].value : null);
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    async function submit() {
        if (!approverUserId) {
            setError(t('submit.needApprover'));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await erpSend(
            apiUrl(`/erp/purchasing/orders/${order.id}/submit`), { expectedVersion: order.version, approverUserId }, t('common.actFailed'),
        );
        setSaving(false);
        if (result.ok) return onDone();
        setError(result.reason === 'ERP_STALE_VERSION' ? t('common.stale') : result.message);
        if (result.status === 409) onStale();
    }

    const title = t('submit.title', { order: order.orderLabel });
    const description = t('submit.description');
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
                    <FormField label={t('field.approver')} required description={approvers.length === 0 ? t('submit.nobody') : undefined}>
                        <Picker id="erp-purchase-approver" search options={approvers} value={approverUserId} onChange={setApproverUserId} />
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="erp-purchase-submit-error">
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
                    <Button
                        variant="primary"
                        onClick={() => void submit()}
                        disabled={saving || approvers.length === 0}
                        loading={saving}
                        id="erp-purchase-submit-confirm"
                    >
                        {t('submit.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
