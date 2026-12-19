'use client';

/**
 * Confirms archiving one CRM rule (Inflect Business P11.3a2). Its own file,
 * reading `useTranslations('modules')` itself, so the destructive-vocabulary
 * guard resolves the confirm label.
 */
import type { Dispatch, SetStateAction } from 'react';
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';

export function ArchiveRuleDialog({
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
            title={t('crm.settings.automation.archiveTitle')}
            description={t('crm.settings.automation.archiveBody', { name })}
            tone="danger"
            confirmLabel={t('crm.settings.automation.archiveConfirm')}
            cancelLabel={t('crm.common.cancel')}
            onConfirm={onConfirm}
        />
    );
}
