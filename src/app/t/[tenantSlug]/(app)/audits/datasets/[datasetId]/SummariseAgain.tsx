'use client';

/** Has the summaries made again once every try failed (Infleqt Audit 6d), or says who can. */
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import type { DatasetDetailView } from '@/app-layer/usecases/audit-datasets';
import { apiPost } from '@/lib/api-client';
import { extractMutationError } from '@/lib/mutations';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { datasetPath, refusedBecause, useDatasetWords } from '../_components/dataset-ui';

export function SummariseAgain({ dataset, onAsked }: { dataset: DatasetDetailView; onAsked: () => Promise<unknown> }) {
    const { t, problem } = useDatasetWords();
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const [asking, setAsking] = useState(false);

    if (!dataset.can.summariseAgain) return <p className="mt-2">{t('detail.summaryAgainWho')}</p>;

    async function ask() {
        setAsking(true);
        try {
            await apiPost(apiUrl(`${datasetPath(dataset.id)}/summarise`), {});
            toast.success(t('detail.summaryAsked'));
        } catch (err) {
            const because = refusedBecause(err);
            toast.error(because ? problem(because.reason) : extractMutationError(err, t('problemElsewhere')));
        }
        // Also after a refusal: somebody else may have asked meanwhile.
        await onAsked();
        setAsking(false);
    }

    return (
        <div className="mt-2 space-y-tight">
            <p>{t('detail.summaryAgainHint')}</p>
            <Button variant="secondary" size="sm" loading={asking} onClick={() => void ask()} id="client-data-summarise-again">
                {t('detail.summaryAgain')}
            </Button>
        </div>
    );
}
