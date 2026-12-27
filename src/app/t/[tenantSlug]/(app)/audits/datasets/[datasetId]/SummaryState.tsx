'use client';

/**
 * Whether the data was added up by item and by month, in plain words, and that
 * its rows were removed (Infleqt Audit 6d). What is imported can be read whatever
 * became of its summaries, so each sentence says so.
 */
import { InlineNotice } from '@/components/ui/inline-notice';
import type { DatasetDetailView } from '@/app-layer/usecases/audit-datasets';
import { isDatasetKind } from '@/lib/audit-datasets/kinds';
import { isSummedByMonth } from '@/lib/audit-datasets/summaries';
import { formatDateTime } from '@inflect/ui/lib/format-date';

import { useDatasetWords } from '../_components/dataset-ui';

export function SummaryState({ dataset: d }: { dataset: DatasetDetailView }) {
    const { t } = useDatasetWords();
    const summary = d.summary;
    if (!summary) return null;
    const byMonth = isDatasetKind(d.datasetKind) && isSummedByMonth(d.datasetKind);
    const notice = {
        PENDING: { variant: 'info', title: t('detail.summaryPendingTitle'), text: t('detail.summaryPendingDesc') },
        PARTIAL: { variant: 'info', title: t('detail.summaryPartialTitle'), text: t('detail.summaryPartialDesc') },
        FAILED: summary.triedAgain
            ? { variant: 'warning', title: t('detail.summaryRetryTitle'), text: t('detail.summaryRetryDesc') }
            : { variant: 'warning', title: t('detail.summaryFailedTitle'), text: summary.failureCode === 'DOES_NOT_ADD_UP' ? t('detail.summaryMismatchDesc') : t('detail.summaryFailedDesc') },
    }[summary.status] as { variant: 'info' | 'warning'; title: string; text: string } | undefined;
    if (notice) {
        return (
            <InlineNotice variant={notice.variant} title={notice.title} id="client-data-summary">
                {notice.text}
            </InlineNotice>
        );
    }
    return (
        <p className="text-sm text-content-muted" id="client-data-summary">
            {t(byMonth ? 'detail.summaryByMonth' : 'detail.summaryByItem', { date: summary.at ? formatDateTime(summary.at) : '' })}
        </p>
    );
}

export function RowsRemoved({ dataset: d }: { dataset: DatasetDetailView }) {
    const { t } = useDatasetWords();
    return (
        <InlineNotice variant="info" title={t('detail.rowsRemovedTitle')} id="client-data-rows-removed">
            {t('detail.rowsRemovedBy', { name: d.linesRemovedBy?.name ?? t('someone'), date: d.linesRemovedAt ? formatDateTime(d.linesRemovedAt) : '' })}
        </InlineNotice>
    );
}
