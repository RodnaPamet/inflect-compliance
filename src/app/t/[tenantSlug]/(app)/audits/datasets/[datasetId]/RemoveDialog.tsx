'use client';

/**
 * Asks before client data goes (Infleqt Audit 6b). A dialog, not the undo
 * toast: complete data is cleared at once and there is nothing to put back.
 */
import type { Dispatch, SetStateAction } from 'react';

import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import type { DatasetDetailView } from '@/app-layer/usecases/audit-datasets';
import { formatDate } from '@inflect/ui/lib/format-date';

import { useDatasetWords } from '../_components/dataset-ui';
import { Sentences, aboutTheFile } from './removal-words';

export function RemoveDialog({ dataset, open, setOpen, onConfirm }: { dataset: DatasetDetailView; open: boolean; setOpen: Dispatch<SetStateAction<boolean>>; onConfirm: () => Promise<void> }) {
    const { t } = useDatasetWords();
    const name = dataset.label;
    return dataset.status === 'COMPLETE' ? (
        <ConfirmDialog
            showModal={open}
            setShowModal={setOpen}
            tone="danger"
            title={t('detail.deleteTitle')}
            description={
                <Sentences
                    of={[
                        dataset.linesRemovedAt
                            ? t('detail.deleteDescRemoved', { name, date: formatDate(dataset.linesRemovedAt) })
                            : t('detail.deleteDesc', { count: dataset.rowsTotal, name }),
                        ...aboutTheFile(t, dataset, 'fileGoneRows'),
                    ]}
                />
            }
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
            description={<Sentences of={[t('detail.removeDesc', { name }), ...aboutTheFile(t, dataset, 'fileGone')]} />}
            confirmLabel={t('detail.removeConfirm')}
            cancelLabel={t('detail.keep')}
            onConfirm={onConfirm}
        />
    );
}
