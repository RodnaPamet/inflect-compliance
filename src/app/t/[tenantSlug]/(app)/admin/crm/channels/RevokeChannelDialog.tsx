'use client';

/**
 * Confirms revoking one mailbox or calendar connection (Inflect Business
 * P08.1b). Its own file, reading `useTranslations('modules')` itself, so the
 * destructive-vocabulary guard resolves the confirm label.
 */
import type { Dispatch, SetStateAction } from 'react';
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';

export function RevokeChannelDialog({
    open,
    setOpen,
    name,
    onConfirm,
}: {
    open: boolean;
    setOpen: Dispatch<SetStateAction<boolean>>;
    name: string;
    onConfirm: () => Promise<void> | void;
}) {
    const t = useTranslations('modules');
    return (
        <ConfirmDialog
            showModal={open}
            setShowModal={setOpen}
            title={t('crm.settings.channels.revokeTitle')}
            description={t('crm.settings.channels.revokeBody', { name })}
            tone="danger"
            confirmLabel={t('crm.settings.channels.revokeConfirm')}
            cancelLabel={t('crm.common.cancel')}
            onConfirm={onConfirm}
        />
    );
}
