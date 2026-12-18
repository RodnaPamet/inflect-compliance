'use client';

/**
 * Confirms archiving a marketing list (Inflect Business P09.1b). Its people
 * stay on it; nothing can be added and no new campaign can name it. The
 * server refuses it while a draft campaign still uses the list. Its own
 * file, reading `useTranslations('modules')` itself, so the
 * destructive-vocabulary guard resolves the confirm label.
 */
import type { Dispatch, SetStateAction } from 'react';
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';

export function ArchiveListDialog({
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
            title={t('crm.marketing.lists.archiveTitle')}
            description={t('crm.marketing.lists.archiveBody', { name })}
            tone="danger"
            confirmLabel={t('crm.marketing.lists.archiveConfirm')}
            cancelLabel={t('crm.common.cancel')}
            onConfirm={onConfirm}
        />
    );
}
