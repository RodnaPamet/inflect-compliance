'use client';

/**
 * Asked before a list that was not sent is left (Inflect Business P25.2c):
 * another job, warehouse or document starts with an empty list.
 */
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';

export function DiscardWorkDialog({ open, onKeep, onDiscard }: { open: boolean; onKeep: () => void; onDiscard: () => void }) {
    const t = useTranslations('modules');
    return (
        <ConfirmDialog
            showModal={open}
            setShowModal={(next) => {
                if (!(typeof next === 'function' ? next(open) : next)) onKeep();
            }}
            title={t('erp.warehouseWork.discardTitle')}
            description={t('erp.warehouseWork.discardDesc')}
            tone="danger"
            confirmLabel={t('erp.warehouseWork.discardConfirm')}
            cancelLabel={t('erp.warehouseWork.keepWorking')}
            onConfirm={onDiscard}
        />
    );
}
