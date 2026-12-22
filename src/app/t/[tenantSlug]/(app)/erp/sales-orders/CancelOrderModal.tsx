'use client';

/** Cancel an order nothing was sent for, with a reason from the closed list. Final: a new order is written instead. */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { ERP_SALES_CANCEL_CODES } from '@/lib/erp/sales-orders';
import { ActDialog } from './ActDialog';
import { salesOrderPath, type SalesOrderDetail } from './sales-orders-ui';
import { useOrderAct, type OrderActProps } from './use-order-act';

export function CancelOrderModal({ order, ...act }: OrderActProps & { order: Pick<SalesOrderDetail['order'], 'id' | 'version' | 'orderLabel'> }) {
    const t = useTranslations('modules');
    const { saving, error, setError, send } = useOrderAct(act, 'erp-sales-order-cancel');
    const [cancelCode, setCancelCode] = useState<string | null>(null);
    const options: ComboboxOption[] = ERP_SALES_CANCEL_CODES.map((c) => ({ value: c, label: t(`erp.salesOrders.cancelCode.${c}`) }));

    function submit() {
        if (!cancelCode) {
            setError(t('erp.salesOrders.cancel.needCode'));
            return;
        }
        void send(`${salesOrderPath(order.id)}/cancel`, { expectedVersion: order.version, cancelCode });
    }

    return (
        <ActDialog
            id="erp-sales-order-cancel-dialog"
            title={t('erp.salesOrders.cancel.title', { order: order.orderLabel })}
            description={t('erp.salesOrders.cancel.description')}
            confirmLabel={t('erp.salesOrders.cancel.submit')}
            keepLabel={t('erp.salesOrders.cancel.keep')}
            danger
            saving={saving}
            error={error}
            onClose={act.onClose}
            onConfirm={submit}
        >
            <FormField label={t('erp.salesOrders.cancel.code')} required>
                <Combobox
                    hideSearch
                    id="erp-sales-order-cancel-code"
                    options={options}
                    selected={options.find((o) => o.value === cancelCode) ?? null}
                    setSelected={(o) => setCancelCode(o?.value ?? null)}
                    matchTriggerWidth
                    buttonProps={{ className: 'w-full' }}
                    caret
                />
            </FormField>
        </ActDialog>
    );
}
