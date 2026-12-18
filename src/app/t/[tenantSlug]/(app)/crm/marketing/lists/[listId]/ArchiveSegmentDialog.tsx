'use client';

/**
 * Confirms archiving a segment (Inflect Business P09.1b). It can no longer
 * be chosen; the server refuses it while a draft campaign still names it.
 * Its own file, reading `useTranslations('modules')` itself, so the
 * destructive-vocabulary guard resolves the confirm label.
 */
import type { Dispatch, SetStateAction } from 'react';
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';

export function ArchiveSegmentDialog({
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
            title={t('crm.marketing.segments.archiveTitle')}
            description={t('crm.marketing.segments.archiveBody', { name })}
            tone="danger"
            confirmLabel={t('crm.marketing.segments.archiveConfirm')}
            cancelLabel={t('crm.common.cancel')}
            onConfirm={onConfirm}
        />
    );
}
