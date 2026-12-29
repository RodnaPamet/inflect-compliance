'use client';

/**
 * How far an import is (Infleqt Audit 6b, 6c): which of its two steps, how much of
 * it, and when it goes on while nobody works on it. Its end is unknown while the
 * file is read, so the bar only moves then; the rows to store are counted.
 */
import { InlineNotice } from '@/components/ui/inline-notice';
import { ProgressBar } from '@/components/ui/progress-bar';
import { Heading } from '@/components/ui/typography';
import type { DatasetDetailView } from '@/app-layer/usecases/audit-datasets';
import { minutesToStore } from '@/lib/audit-datasets/limits';

import { useDatasetWords } from '../_components/dataset-ui';

export function RunningPanel({ dataset }: { dataset: DatasetDetailView }) {
    const { t, clock } = useDatasetWords();
    const { status, waiting, rowsStored: stored, rowsTotal: total } = dataset;
    const queued = status === 'QUEUED';
    const loading = status === 'LOADING';
    const facts = queued
        ? []
        : loading
          ? [t('detail.loadingRows', { stored, total }), ...(waiting ? [] : [t('detail.minutesLeft', { count: minutesToStore(total - stored) })])]
          : [...(dataset.rowsChecked > 0 && !waiting ? [t('detail.checkingRows', { count: dataset.rowsChecked })] : []), t('detail.checkingWhy')];
    const wait = !waiting
        ? null
        : waiting.quietHours && waiting.until
          ? t('detail.waitsForMorning', { time: clock(waiting.until) })
          : queued
            ? t('detail.waitingDesc')
            : waiting.until
              ? t('detail.waitsItsTurn')
              : t('detail.waitsInterrupted');
    return (
        <section className="space-y-default rounded-lg border border-border-subtle p-4" id="client-data-running">
            <div className="space-y-tight">
                <Heading level={3} as="h2">
                    {queued ? t('detail.waitingTitle') : loading ? t('detail.loadingTitle') : t('detail.checkingTitle')}
                </Heading>
                {facts.length > 0 && <p className="text-sm text-content-muted">{facts.join(' ')}</p>}
            </div>
            {wait && (
                <InlineNotice variant="info" id="client-data-waits">
                    {wait}
                    {loading && ` ${t('detail.waitsKept')}`}
                </InlineNotice>
            )}
            {/* Nothing moves while it waits, so a bar that moves would say otherwise. */}
            {(loading || !waiting) && <ProgressBar aria-label={t('detail.progress')} indeterminate={!loading} value={stored} max={total} showValue={loading} />}
            <p className="text-xs text-content-subtle">{t('detail.leaveHint')}</p>
        </section>
    );
}
