'use client';

/**
 * Confirms withdrawing a reply that has not left yet (Inflect Business
 * P08.2b). Only a queued reply can be withdrawn; once the send job has
 * taken it, it is too late. Its own file, reading
 * `useTranslations('modules')` itself, so the destructive-vocabulary guard
 * resolves the confirm label.
 */
import type { Dispatch, SetStateAction } from 'react';
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';

export function CancelReplyDialog({
    open,
    setOpen,
    onConfirm,
}: {
    open: boolean;
    setOpen: Dispatch<SetStateAction<boolean>>;
    onConfirm: () => Promise<void> | void;
}) {
    const t = useTranslations('modules');
    return (
        <ConfirmDialog
            showModal={open}
            setShowModal={setOpen}
            title={t('crm.inbox.reply.cancelTitle')}
            description={t('crm.inbox.reply.cancelBody')}
            tone="danger"
            confirmLabel={t('crm.inbox.reply.cancelConfirm')}
            cancelLabel={t('crm.common.cancel')}
            onConfirm={onConfirm}
        />
    );
}
