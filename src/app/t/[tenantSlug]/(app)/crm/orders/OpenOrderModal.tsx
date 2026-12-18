'use client';

/**
 * Open a sales order for an accepted revision (Inflect Business P10.1b): the
 * customer's own order reference, the shop or sales point, and a note. The
 * order starts as a draft until the customer's confirmation is recorded.
 *
 * One create key per opening, kept while the person sends the same draft
 * again, so a lost answer replays the order rather than asking for another;
 * a changed draft takes a new key. A revision that already has an order
 * answers that order, whoever opened it.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import { crmSend } from '@/lib/crm/send';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmT } from '../_shared/use-crm-ui';
import { newQuoteCommandId } from '../quotes/quote-ui';
import { openOrderBody, ORDER_NOTE_MAX, ORDER_REFERENCE_MAX, type OrderOpenWire } from './order-ui';

interface Draft {
    customerReference: string;
    shopReference: string;
    note: string;
}

const EMPTY: Draft = { customerReference: '', shopReference: '', note: '' };

export function OpenOrderModal({
    revisionId,
    open,
    onClose,
    onDone,
}: {
    revisionId: string;
    open: boolean;
    onClose: () => void;
    /** The order was opened, or the revision's order already existed. */
    onDone: (result: { orderId: string; existing: boolean }) => void;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const [draft, setDraft] = useState<Draft>(EMPTY);
    const [key, setKey] = useState<{ value: string; sent: string | null }>(() => ({ value: newQuoteCommandId('crm-order-open'), sent: null }));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    if (open && !wasOpen) {
        setWasOpen(true);
        setDraft(EMPTY);
        setKey({ value: newQuoteCommandId('crm-order-open'), sent: null });
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    async function submit() {
        const shape = JSON.stringify(draft);
        const createKey = key.sent === null || key.sent === shape ? key.value : newQuoteCommandId('crm-order-open');
        setKey({ value: createKey, sent: shape });
        setSaving(true);
        setError(null);
        const result = await crmSend<OrderOpenWire>(apiUrl('/crm/orders'), 'POST', openOrderBody(draft, revisionId, createKey), t('crm.orders.open.failed'));
        setSaving(false);
        if (!result.ok) {
            setError(result.message);
            return;
        }
        if (result.body.outcome === 'REFUSED') {
            setError(t(`crm.quotes.order.refusal.${result.body.refusal.code}`));
            return;
        }
        onDone({ orderId: result.body.order.order.id, existing: result.body.outcome === 'EXISTING' });
    }

    const title = t('crm.orders.open.title');
    const description = t('crm.orders.open.description');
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
                    <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                        <FormField label={t('crm.orders.field.customerReference')} description={t('crm.orders.open.customerReferenceHint')}>
                            <Input
                                id="crm-order-open-customer-reference"
                                value={draft.customerReference}
                                onChange={(e) => setDraft((d) => ({ ...d, customerReference: e.target.value }))}
                                maxLength={ORDER_REFERENCE_MAX}
                            />
                        </FormField>
                        <FormField label={t('crm.orders.field.shopReference')} description={t('crm.orders.open.shopReferenceHint')}>
                            <Input
                                id="crm-order-open-shop-reference"
                                value={draft.shopReference}
                                onChange={(e) => setDraft((d) => ({ ...d, shopReference: e.target.value }))}
                                maxLength={ORDER_REFERENCE_MAX}
                            />
                        </FormField>
                    </div>
                    <FormField label={t('crm.orders.field.note')}>
                        <Textarea
                            id="crm-order-open-note"
                            value={draft.note}
                            onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))}
                            rows={3}
                            maxLength={ORDER_NOTE_MAX}
                        />
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-order-open-error">
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="crm-order-open-submit">
                        {t('crm.orders.open.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
