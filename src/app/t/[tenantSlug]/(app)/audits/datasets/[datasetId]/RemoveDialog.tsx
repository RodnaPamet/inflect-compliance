'use client';

/**
 * Asks before client data goes (Infleqt Audit 6b). A dialog, not the undo
 * toast: complete data is cleared at once and there is nothing to put back.
 */
import type { Dispatch, SetStateAction } from 'react';
import { useTranslations } from 'next-intl';

import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import type { DatasetDetailView } from '@/app-layer/usecases/audit-datasets';

export function RemoveDialog({ dataset, open, setOpen, onConfirm }: { dataset: DatasetDetailView; open: boolean; setOpen: Dispatch<SetStateAction<boolean>>; onConfirm: () => Promise<void> }) {
    const t = useTranslations('auditDatasets');
    const name = dataset.label;
    return dataset.status === 'COMPLETE' ? (
        <ConfirmDialog
            showModal={open}
            setShowModal={setOpen}
            tone="danger"
            title={t('detail.deleteTitle')}
            description={t('detail.deleteDesc', { count: dataset.rowsTotal, name })}
            confirmLabel={t('detail.deleteConfirm')}
            cancelLabel={t('detail.keep')}
            onConfirm={onConfirm}
        />
    ) : (
        <ConfirmDialog
            showModal={open}
            setShowModal={setOpen}
            tone="danger"
            title={t('detail.removeTitle')}
            description={t('detail.removeDesc', { name })}
            confirmLabel={t('detail.removeConfirm')}
            cancelLabel={t('detail.keep')}
            onConfirm={onConfirm}
        />
    );
}
