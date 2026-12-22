'use client';

/**
 * Confirm, as a second person, what somebody else said about a bill (Inflect
 * Business P25.3f). It names the version on screen; an older one is refused
 * and the list is read again.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useMemberName, usePurchasingT } from '../_shared/use-purchasing-ui';
import type { BillWaitingWire } from './BillsWaiting';

export function ConfirmStatementModal({
    bill,
    onClose,
    onDone,
    onStale,
}: {
    bill: BillWaitingWire;
    onClose: () => void;
    onDone: () => void;
    onStale: () => void;
}) {
    const t = usePurchasingT();
    const apiUrl = useTenantApiUrl();
    const memberName = useMemberName(t('common.unknownMember'));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const statement = bill.statement;

    async function submit() {
        setSaving(true);
        setError(null);
        const result = await erpSend(apiUrl(`/erp/supplier-bills/${bill.id}/order-statement/confirm`), { expectedVersion: statement?.version }, t('common.actFailed'));
        setSaving(false);
        if (result.ok) return onDone();
        setError(result.reason === 'ERP_STALE_VERSION' ? t('common.stale') : result.message);
        if (result.status === 409) onStale();
    }

    const title = t('statement.confirmTitle', { bill: bill.billNumber ?? t('matches.unnamedBill') });
    const description = t('statement.confirmDescription');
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
                <div className="space-y-default text-sm text-content-default">
                    {statement && <p>{t('waiting.stated', { name: memberName(statement.statedByUserId), reason: t(`statementCode.${statement.reasonCode}`) })}</p>}
                    {statement?.note && <p className="whitespace-pre-wrap break-words" id="erp-bill-statement-words">{statement.note}</p>}
                    {error && (
                        <p className="text-content-error" role="alert" id="erp-bill-statement-confirm-error">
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
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="erp-bill-statement-confirm">
                        {t('statement.confirmSubmit')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
