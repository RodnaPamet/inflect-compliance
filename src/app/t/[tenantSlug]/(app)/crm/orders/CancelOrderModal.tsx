'use client';

/**
 * Cancel an order that no finance entry names yet (Inflect Business P10.1b):
 * a closed reason and a note (`OTHER` needs one). The command names the
 * version on screen and one command id per opening, so a stale page is
 * refused and a retry cancels once. The confirmations already recorded stay
 * in the order's history.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import { crmSend } from '@/lib/crm/send';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmT } from '../_shared/use-crm-ui';
import { newQuoteCommandId } from '../quotes/quote-ui';
import { cancelOrderBody, ORDER_CANCEL_REASON_VALUES, ORDER_NOTE_MAX, type OrderWire } from './order-ui';

export function CancelOrderModal({
    order,
    open,
    onClose,
    onDone,
    onStale,
}: {
    order: Pick<OrderWire, 'id' | 'version'>;
    open: boolean;
    onClose: () => void;
    onDone: () => void;
    /** The order changed since it was read: the sheet reads it again. */
    onStale: () => void;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const [reasonCode, setReasonCode] = useState<string | null>(null);
    const [note, setNote] = useState('');
    const [commandId, setCommandId] = useState<string>(() => newQuoteCommandId('crm-order-cancel'));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    if (open && !wasOpen) {
        setWasOpen(true);
        setReasonCode(null);
        setNote('');
        setCommandId(newQuoteCommandId('crm-order-cancel'));
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    const reasonOptions: ComboboxOption[] = ORDER_CANCEL_REASON_VALUES.map((r) => ({ value: r, label: t(`crm.orders.cancelReason.${r}`) }));

    async function submit() {
        const built = cancelOrderBody({ reasonCode, note }, order.version, commandId);
        if (!built.ok) {
            setError(t(`crm.orders.cancel.need.${built.missing}`));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await crmSend(apiUrl(`/crm/orders/${order.id}/cancel`), 'POST', built.body, t('crm.orders.cancel.failed'));
        setSaving(false);
        if (!result.ok) {
            setError(result.reason === 'CRM_STALE_VERSION' ? t('crm.orders.stale') : result.message);
            if (result.reason === 'CRM_STALE_VERSION') onStale();
            return;
        }
        onDone();
    }

    const title = t('crm.orders.cancel.title');
    const description = t('crm.orders.cancel.description');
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
                    <FormField label={t('crm.orders.field.cancelReason')} required>
                        <Combobox
                            hideSearch
                            id="crm-order-cancel-reason"
                            options={reasonOptions}
                            selected={reasonOptions.find((o) => o.value === reasonCode) ?? null}
                            setSelected={(o) => setReasonCode(o?.value ?? null)}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full' }}
                            caret
                        />
                    </FormField>
                    <FormField label={t('crm.orders.field.note')} required={reasonCode === 'OTHER'}>
                        <Textarea id="crm-order-cancel-note" value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={ORDER_NOTE_MAX} />
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-order-cancel-error">
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('crm.orders.cancel.keep')}
                    </Button>
                    <Button variant="destructive" onClick={() => void submit()} disabled={saving} loading={saving} id="crm-order-cancel-submit">
                        {t('crm.orders.cancel.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
