'use client';

/**
 * Asks before an import is reversed (P03.3c). Reversal removes the records
 * the batch created and nobody has touched since, so it is a destructive
 * confirmation; the records somebody changed are kept and listed for review.
 */
import type { Dispatch, SetStateAction } from 'react';
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';

export function ReverseImportDialog({
    open,
    setOpen,
    onConfirm,
}: {
    open: boolean;
    setOpen: Dispatch<SetStateAction<boolean>>;
    onConfirm: () => void;
}) {
    const t = useTranslations('modules');
    return (
        <ConfirmDialog
            showModal={open}
            setShowModal={setOpen}
            title={t('crm.imports.detail.reverseTitle')}
            description={t('crm.imports.detail.reverseBody')}
            tone="danger"
            confirmLabel={t('crm.imports.detail.reverseConfirm')}
            cancelLabel={t('crm.common.cancel')}
            onConfirm={onConfirm}
        />
    );
}
