'use client';

/**
 * Confirms removing a product's link to a stock item (Inflect Business
 * P10.2b). Its own file, reading `useTranslations('modules')` itself, so the
 * destructive-vocabulary guard resolves the confirm label. The deliveries
 * and returns already counted stay on their orders.
 */
import type { Dispatch, SetStateAction } from 'react';
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';

export function UnlinkProductDialog({
    open,
    setOpen,
    productName,
    itemId,
    onConfirm,
}: {
    open: boolean;
    setOpen: Dispatch<SetStateAction<boolean>>;
    productName: string;
    itemId: string;
    onConfirm: () => Promise<void> | void;
}) {
    const t = useTranslations('modules');
    return (
        <ConfirmDialog
            showModal={open}
            setShowModal={setOpen}
            title={t('crm.settings.stock.unlinkTitle')}
            description={t('crm.settings.stock.unlinkBody', { product: productName, item: itemId })}
            tone="danger"
            confirmLabel={t('crm.settings.stock.unlinkConfirm')}
            cancelLabel={t('crm.common.cancel')}
            onConfirm={onConfirm}
        />
    );
}
