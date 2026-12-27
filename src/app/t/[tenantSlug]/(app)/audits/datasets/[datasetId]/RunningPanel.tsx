'use client';

/** How far an import is (Infleqt Audit 6b). Its end is unknown while the file is checked, so the bar only moves; the rows to store are counted. */
import { ProgressBar } from '@/components/ui/progress-bar';
import { Heading } from '@/components/ui/typography';
import type { DatasetDetailView } from '@/app-layer/usecases/audit-datasets';

import { useDatasetWords } from '../_components/dataset-ui';

export function RunningPanel({ dataset }: { dataset: DatasetDetailView }) {
    const { t } = useDatasetWords();
    const loading = dataset.status === 'LOADING';
    const waiting = dataset.status === 'QUEUED';
    return (
        <section className="space-y-default rounded-lg border border-border-default p-4" id="client-data-running" aria-live="polite">
            <div className="space-y-tight">
                <Heading level={3} as="h2">
                    {waiting ? t('detail.waitingTitle') : loading ? t('detail.loadingTitle') : t('detail.checkingTitle')}
                </Heading>
                <p className="text-sm text-content-muted">
                    {waiting
                        ? t('detail.waitingDesc')
                        : loading
                          ? t('detail.loadingRows', { stored: dataset.rowsStored, total: dataset.rowsTotal })
                          : dataset.rowsChecked > 0
                            ? t('detail.checkingRows', { count: dataset.rowsChecked })
                            : null}
                </p>
            </div>
            <ProgressBar aria-label={t('detail.progress')} indeterminate={!loading} value={dataset.rowsStored} max={dataset.rowsTotal} showValue={loading} />
            <p className="text-xs text-content-subtle">{t('detail.leaveHint')}</p>
        </section>
    );
}
