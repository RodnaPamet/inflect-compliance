'use client';

/**
 * Whether the data was added up by item and by month, in plain words, and that
 * its rows were removed (Infleqt Audit 6d). What is imported can be read whatever
 * became of its summaries, so each sentence says so.
 */
import { InlineNotice } from '@/components/ui/inline-notice';
import type { DatasetDetailView } from '@/app-layer/usecases/audit-datasets';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { isDatasetKind } from '@/lib/audit-datasets/kinds';
import { isSummedByMonth } from '@/lib/audit-datasets/summaries';
import { formatDate } from '@inflect/ui/lib/format-date';

import { useDatasetWords } from '../_components/dataset-ui';
import { SummariseAgain } from './SummariseAgain';

export function SummaryState({ dataset: d, onAsked }: { dataset: DatasetDetailView; onAsked: () => Promise<unknown> }) {
    const { t, clock, moment } = useDatasetWords();
    const summary = d.summary;
    if (!summary) return null;
    const byMonth = isDatasetKind(d.datasetKind) && isSummedByMonth(d.datasetKind);
    if (summary.waitsUntil) {
        return (
            <InlineNotice variant="info" title={t('detail.summaryNightTitle')} id="client-data-summary">
                {t('detail.summaryNightDesc', { time: clock(summary.waitsUntil) })}
            </InlineNotice>
        );
    }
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
                {/* Nothing tries by itself any more. */}
                {summary.status === 'FAILED' && !summary.triedAgain && <SummariseAgain dataset={d} onAsked={onAsked} />}
            </InlineNotice>
        );
    }
    return (
        <p className="text-sm text-content-muted" id="client-data-summary">
            {t(byMonth ? 'detail.summaryByMonth' : 'detail.summaryByItem', { date: summary.at ? moment(summary.at) : '' })}
        </p>
    );
}

export function RowsRemoved({ dataset: d }: { dataset: DatasetDetailView }) {
    const { t, moment } = useDatasetWords();
    const { deletedAt } = d.sourceFile;
    const again = deletedAt ? t('detail.fileGoneRows', { date: formatDate(deletedAt) }) : isAuditReadOnly(d.audit.status) ? null : t('detail.rowsAgain');
    return (
        <InlineNotice variant="info" title={t('detail.rowsRemovedTitle')} id="client-data-rows-removed">
            <p>{t('detail.rowsRemovedBy', { name: d.linesRemovedBy?.name ?? t('someone'), date: d.linesRemovedAt ? moment(d.linesRemovedAt) : '' })}</p>
            {again && <p>{again}</p>}
        </InlineNotice>
    );
}
