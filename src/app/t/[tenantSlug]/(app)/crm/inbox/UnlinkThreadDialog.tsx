'use client';

/**
 * Confirms taking a conversation's customer links away (Inflect Business
 * P08.2b). Only CRM's association goes; the mail stays as it is, and the
 * conversation can be linked again. Its own file, reading
 * `useTranslations('modules')` itself, so the destructive-vocabulary guard
 * resolves the confirm label.
 */
import type { Dispatch, SetStateAction } from 'react';
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';

export function UnlinkThreadDialog({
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
            title={t('crm.inbox.unlink.title')}
            description={t('crm.inbox.unlink.body')}
            tone="danger"
            confirmLabel={t('crm.inbox.unlink.confirm')}
            cancelLabel={t('crm.common.cancel')}
            onConfirm={onConfirm}
        />
    );
}
