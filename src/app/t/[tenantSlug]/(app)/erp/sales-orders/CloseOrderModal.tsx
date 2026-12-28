'use client';

/**
 * Close an order whose rest is not wanted, with a reason from the closed list
 * (Inflect Business P25.3e). Nothing more is held or sent for it; what was
 * sent may still be recorded as delivered or come back. Final. "Another
 * cause" is said in words, and the note stays inside the workspace.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Textarea } from '@/components/ui/textarea';
import { ERP_SALES_CLOSE_CODES, ERP_SALES_CLOSING_NOTE_MAX } from '@/lib/erp/sales-orders';
import { ActModal } from '../_shared/ActModal';
import { salesOrderPath, type SalesOrderDetail } from './sales-orders-ui';
import { useOrderAct, type OrderActProps } from './use-order-act';

export function CloseOrderModal({ order, ...act }: OrderActProps & { order: Pick<SalesOrderDetail['order'], 'id' | 'version' | 'orderLabel'> }) {
    const t = useTranslations('modules');
    const { commandId, saving, error, setError, send } = useOrderAct(act, 'erp-sales-order-close');
    const [closeCode, setCloseCode] = useState<string | null>(null);
    const [note, setNote] = useState('');
    const options: ComboboxOption[] = ERP_SALES_CLOSE_CODES.map((c) => ({ value: c, label: t(`erp.salesOrders.closeCode.${c}`) }));

    function submit() {
        const typed = note.trim();
        if (!closeCode || (closeCode === 'OTHER' && typed === '')) {
            setError(t(closeCode ? 'erp.salesOrders.close.needNote' : 'erp.salesOrders.close.needCode'));
            return;
        }
        void send(`${salesOrderPath(order.id)}/close`, { expectedVersion: order.version, closeCode, ...(typed ? { note: typed } : {}), commandId });
    }

    return (
        <ActModal
            id="erp-sales-order-close-dialog"
            title={t('erp.salesOrders.close.title', { order: order.orderLabel })}
            description={t('erp.salesOrders.close.description')}
            confirm={t('erp.salesOrders.close.submit')}
            dismiss={t('erp.salesOrders.close.keep')}
            danger
            act={{ saving, error }}
            onClose={act.onClose}
            onConfirm={submit}
        >
            <FormField label={t('erp.salesOrders.close.code')} required>
                <Combobox
                    hideSearch
                    id="erp-sales-order-close-code"
                    options={options}
                    selected={options.find((o) => o.value === closeCode) ?? null}
                    setSelected={(o) => setCloseCode(o?.value ?? null)}
                    matchTriggerWidth
                    buttonProps={{ className: 'w-full' }}
                    caret
                />
            </FormField>
            <FormField label={t('erp.salesOrders.close.note')} required={closeCode === 'OTHER'}>
                <Textarea id="erp-sales-order-close-note" rows={3} maxLength={ERP_SALES_CLOSING_NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} />
            </FormField>
        </ActModal>
    );
}
