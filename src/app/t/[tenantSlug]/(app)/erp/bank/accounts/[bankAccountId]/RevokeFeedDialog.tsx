'use client';

/**
 * Confirms ending one bank feed's consent (Inflect Business P20.3c). Its own
 * file, reading `useTranslations('modules')` itself, so the
 * destructive-vocabulary guard resolves the confirm label.
 */
import type { Dispatch, SetStateAction } from 'react';
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';

export function RevokeFeedDialog({ open, setOpen, onConfirm }: { open: boolean; setOpen: Dispatch<SetStateAction<boolean>>; onConfirm: () => Promise<void> | void }) {
    const t = useTranslations('modules');
    return (
        <ConfirmDialog
            showModal={open}
            setShowModal={setOpen}
            title={t('erp.bank.feed.revokeTitle')}
            description={t('erp.bank.feed.revokeBody')}
            tone="danger"
            confirmLabel={t('erp.bank.feed.revokeConfirm')}
            cancelLabel={t('erp.bank.cancel')}
            onConfirm={onConfirm}
        />
    );
}
