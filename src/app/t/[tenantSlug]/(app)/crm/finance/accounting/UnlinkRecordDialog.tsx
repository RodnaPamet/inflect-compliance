'use client';

/**
 * Confirms retiring one link to the accounting book (Inflect Business
 * P07.2b). Its own file, reading `useTranslations('modules')` itself,
 * so the destructive-vocabulary guard resolves the confirm label.
 */
import type { Dispatch, SetStateAction } from 'react';
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';

export function UnlinkRecordDialog({
    open,
    setOpen,
    name,
    externalId,
    onConfirm,
}: {
    open: boolean;
    setOpen: Dispatch<SetStateAction<boolean>>;
    name: string | null;
    externalId: string;
    onConfirm: () => Promise<void> | void;
}) {
    const t = useTranslations('modules');
    return (
        <ConfirmDialog
            showModal={open}
            setShowModal={setOpen}
            title={t('crm.finance.accounting.unlinkTitle')}
            description={t('crm.finance.accounting.unlinkBody', {
                name: name ?? t('crm.finance.accounting.hiddenRecord'),
                id: externalId,
            })}
            tone="danger"
            confirmLabel={t('crm.finance.accounting.unlinkConfirm')}
            cancelLabel={t('crm.common.cancel')}
            onConfirm={onConfirm}
        />
    );
}
