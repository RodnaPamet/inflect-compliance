'use client';

/**
 * Say that a bill is not for goods on an order (Inflect Business P25.3f), with
 * a reason from a closed list. It is said once per bill. The dialog keeps one
 * command id, so an answer that never arrived is asked for again rather than
 * said twice.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import { ERP_BILL_ORDER_STATEMENT_CODES, ERP_BILL_STATEMENT_WORDS_MAX, statementNeedsSecondPerson } from '@/lib/erp/bill-order-need';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { codeOptions, Picker } from '../_shared/Picker';
import { usePurchasingT } from '../_shared/use-purchasing-ui';
import type { BillWaitingWire } from './BillsWaiting';

export function NotForOrderModal({
    bill,
    onClose,
    onDone,
    onStale,
}: {
    bill: BillWaitingWire;
    onClose: () => void;
    /** Whether the bill still waits for a second person. */
    onDone: (waits: boolean) => void;
    onStale: () => void;
}) {
    const t = usePurchasingT();
    const apiUrl = useTenantApiUrl();
    const [reasonCode, setReasonCode] = useState<string | null>(null);
    const [note, setNote] = useState('');
    const [commandId] = useState(() => newErpCommandId('erp-bill-statement'));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function submit() {
        if (!reasonCode) {
            setError(t('common.needReason'));
            return;
        }
        if (reasonCode === 'OTHER' && !note.trim()) {
            setError(t('statement.needNote'));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await erpSend<{ statement: { stands: boolean } }>(
            apiUrl(`/erp/supplier-bills/${bill.id}/order-statement`),
            { reasonCode, ...(reasonCode === 'OTHER' ? { note: note.trim() } : {}), commandId },
            t('common.actFailed'),
        );
        setSaving(false);
        if (result.ok) return onDone(!result.body.statement.stands);
        setError(result.message);
        if (result.status === 409) onStale();
    }

    const title = t('statement.title', { bill: bill.billNumber ?? t('matches.unnamedBill') });
    const description = t('statement.description');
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
                    <FormField
                        label={t('statement.reason')}
                        required
                        description={reasonCode && statementNeedsSecondPerson(reasonCode) ? t('statement.secondPerson') : undefined}
                    >
                        <Picker
                            id="erp-bill-statement-reason"
                            options={codeOptions(ERP_BILL_ORDER_STATEMENT_CODES, (code) => t(`statementCode.${code}`))}
                            value={reasonCode}
                            onChange={setReasonCode}
                        />
                    </FormField>
                    {reasonCode === 'OTHER' && (
                        <FormField label={t('statement.note')} required>
                            <Textarea id="erp-bill-statement-note" value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={ERP_BILL_STATEMENT_WORDS_MAX} />
                        </FormField>
                    )}
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="erp-bill-statement-error">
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
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="erp-bill-statement-submit">
                        {t('statement.submit')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
