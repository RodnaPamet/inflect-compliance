'use client';

/**
 * Asks before a customer link is revoked (Inflect Business P06.3c). A revoked
 * link is final: whoever holds its address reads nothing from then on, and a
 * new link is made for anybody who should still read the offer.
 */
import type { Dispatch, SetStateAction } from 'react';
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';

export function RevokeQuoteLinkDialog({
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
            title={t('crm.quotes.link.revokeTitle')}
            description={t('crm.quotes.link.revokeBody')}
            tone="danger"
            confirmLabel={t('crm.quotes.link.revokeConfirm')}
            cancelLabel={t('crm.common.cancel')}
            onConfirm={onConfirm}
        />
    );
}
