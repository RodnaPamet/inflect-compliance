'use client';

/**
 * Removing the rows of a completed audit's data (Infleqt Audit 6d), asked first:
 * what goes and what stays. A dialog, not the undo toast: they are cleared at
 * once and there is nothing to put back.
 */
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/hooks';
import type { DatasetDetailView } from '@/app-layer/usecases/audit-datasets';
import { apiPost } from '@/lib/api-client';
import { extractMutationError } from '@/lib/mutations';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { datasetPath, refusedBecause, useDatasetWords } from '../_components/dataset-ui';
import { Sentences, aboutTheFile } from './removal-words';

export function RemoveRows({ dataset, onRemoved }: { dataset: DatasetDetailView; onRemoved: () => Promise<unknown> }) {
    const { t, problem } = useDatasetWords();
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const [asking, setAsking] = useState(false);

    async function remove() {
        try {
            await apiPost(apiUrl(`${datasetPath(dataset.id)}/remove-lines`), {});
        } catch (err) {
            const because = refusedBecause(err);
            toast.error(because ? problem(because.reason) : extractMutationError(err, t('problemElsewhere')));
            // Kept open: what is said is about this very question.
            throw err;
        }
        toast.success(t('detail.rowsRemoved'));
        await onRemoved();
    }

    return (
        <>
            <Button variant="secondary" size="sm" onClick={() => setAsking(true)} id="client-data-remove-rows">
                {t('detail.removeRows')}
            </Button>
            <ConfirmDialog
                showModal={asking}
                setShowModal={setAsking}
                tone="danger"
                title={t('detail.removeRowsTitle')}
                description={
                    <Sentences
                        of={[
                            t('detail.removeRowsWhy'),
                            t('detail.removeRowsGone', { count: dataset.rowsTotal, name: dataset.label }),
                            // The rows are the only place they are in.
                            ...(dataset.summary?.status === 'PARTIAL' ? [t('detail.removeRowsMonths')] : []),
                            t('detail.removeRowsStays'),
                            ...aboutTheFile(t, dataset, 'fileGoneRows'),
                        ]}
                    />
                }
                confirmLabel={t('detail.removeRowsConfirm')}
                cancelLabel={t('detail.keep')}
                onConfirm={remove}
            />
        </>
    );
}
