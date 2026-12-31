'use client';

/** Stops an import that waits or runs (Infleqt Audit 6c), after a question: many minutes of work go with it. */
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

export function StopImport({ dataset, onStopped }: { dataset: DatasetDetailView; onStopped: () => Promise<unknown> }) {
    const { t, problem } = useDatasetWords();
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const [asking, setAsking] = useState(false);

    async function stop() {
        try {
            await apiPost(apiUrl(`${datasetPath(dataset.id)}/cancel`), {});
            toast.success(t('detail.stopped'));
        } catch (err) {
            const because = refusedBecause(err);
            toast.error(because ? problem(because.reason) : extractMutationError(err, t('problemElsewhere')));
            // It ended while the question stood there: the page says how.
            if (because?.reason !== 'DATASET_NOT_RUNNING') throw err;
        }
        await onStopped();
    }

    return (
        <>
            <Button variant="secondary" size="sm" onClick={() => setAsking(true)} id="client-data-stop">
                {t('detail.stop')}
            </Button>
            <ConfirmDialog
                showModal={asking}
                setShowModal={setAsking}
                tone="warning"
                title={t('detail.stopTitle')}
                description={<Sentences of={[t('detail.stopDesc', { name: dataset.label }), ...aboutTheFile(t, dataset, 'fileGone')]} />}
                confirmLabel={t('detail.stop')}
                cancelLabel={t('detail.stopKeep')}
                onConfirm={stop}
            />
        </>
    );
}
