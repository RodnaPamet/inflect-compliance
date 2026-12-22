'use client';

/** Confirm a draft: from then on its lines are fixed and stock may be held for it. Nothing is sent or reserved by it. */
import { useTranslations } from 'next-intl';
import { ActDialog } from './ActDialog';
import { salesOrderPath, type SalesOrderDetail } from './sales-orders-ui';
import { useOrderAct, type OrderActProps } from './use-order-act';

export function ConfirmOrderModal({ order, ...act }: OrderActProps & { order: Pick<SalesOrderDetail['order'], 'id' | 'version' | 'orderLabel'> }) {
    const t = useTranslations('modules');
    const { saving, error, send } = useOrderAct(act, 'erp-sales-order-confirm');
    return (
        <ActDialog
            id="erp-sales-order-confirm-dialog"
            title={t('erp.salesOrders.confirm.title', { order: order.orderLabel })}
            description={t('erp.salesOrders.confirm.description')}
            confirmLabel={t('erp.salesOrders.confirm.submit')}
            saving={saving}
            error={error}
            onClose={act.onClose}
            onConfirm={() => void send(`${salesOrderPath(order.id)}/confirm`, { expectedVersion: order.version })}
        >
            <p className="text-sm text-content-default">{t('erp.salesOrders.confirm.effect')}</p>
        </ActDialog>
    );
}
