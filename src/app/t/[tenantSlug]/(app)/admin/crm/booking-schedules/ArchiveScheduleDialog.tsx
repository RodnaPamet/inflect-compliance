'use client';

/**
 * Confirms archiving one booking schedule (Inflect Business P08.3c). Its own
 * file, reading `useTranslations('modules')` itself, so the
 * destructive-vocabulary guard resolves the confirm label.
 */
import type { Dispatch, SetStateAction } from 'react';
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';

export function ArchiveScheduleDialog({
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
            title={t('crm.settings.bookingSchedules.archiveTitle')}
            description={t('crm.settings.bookingSchedules.archiveBody', { name })}
            tone="danger"
            confirmLabel={t('crm.settings.bookingSchedules.archiveConfirm')}
            cancelLabel={t('crm.common.cancel')}
            onConfirm={onConfirm}
        />
    );
}
