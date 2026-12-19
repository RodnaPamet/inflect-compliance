'use client';

/**
 * Confirms archiving one delivery-note template (Inflect Business P10.3b). Its
 * own file, reading `useTranslations('modules')` itself, so the
 * destructive-vocabulary guard resolves the confirm label.
 */
import type { Dispatch, SetStateAction } from 'react';
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';

export function ArchiveTemplateDialog({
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
            title={t('crm.settings.deliveryNotes.archiveTitle')}
            description={t('crm.settings.deliveryNotes.archiveBody', { name })}
            tone="danger"
            confirmLabel={t('crm.settings.deliveryNotes.archiveConfirm')}
            cancelLabel={t('crm.common.cancel')}
            onConfirm={onConfirm}
        />
    );
}
